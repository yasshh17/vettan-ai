export interface GateConfig {
  marginDb: number
  minDb: number
  onsetFrames: number
  hangoverMs: number
}

export const DEFAULT_GATE: GateConfig = { marginDb: 12, minDb: -55, onsetFrames: 2, hangoverMs: 150 }

// The mic sends exact zeros until audio flows (-180 dB here); a floor seeded there hears the room as speech.
const SILENT_DB = -100
const STEADY_DB = 3
// In 20 ms frames. The mic overshoots ~0.2 s after opening, so a steady stretch before 1 s proves nothing.
const SETTLE_WINDOW = 15
const SETTLE_MIN = 50
const SETTLE_MAX = 150

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]

/** Speech/silence from mic level frames, against a noise floor that follows the room. */
export class SpeechGate {
  speaking = false
  private floor: number | null = null
  private settling: number[] = []
  private settleFrames = 0
  private loudRun = 0
  private lastLoudAt = -Infinity

  constructor(private cfg: GateConfig = DEFAULT_GATE) {}

  get noiseFloor(): number {
    return this.floor ?? this.cfg.minDb
  }

  push(t: number, db: number): { edge: "onset" | "offset" | null; loud: boolean } {
    const silent = db <= SILENT_DB
    if (this.floor === null) {
      if (silent) return { edge: null, loud: false }
      this.settleFrames += 1
      this.settling.push(db)
      if (this.settling.length > 2 * SETTLE_WINDOW) this.settling.shift()
      const recent = median(this.settling.slice(-SETTLE_WINDOW))
      const steady =
        this.settleFrames >= SETTLE_MIN && Math.abs(recent - median(this.settling.slice(0, SETTLE_WINDOW))) <= STEADY_DB
      if (!steady && this.settleFrames < SETTLE_MAX) return { edge: null, loud: false }
      this.floor = recent
      this.settling = []
      this.settleFrames = 0
    }
    const loud = !silent && db > Math.max(this.floor + this.cfg.marginDb, this.cfg.minDb)
    // Creeps up even while loud, so a fan that starts mid-session stops reading as speech within ~20 s.
    if (!silent) this.floor += (db - this.floor) * (db < this.floor ? 0.3 : loud ? 0.001 : 0.02)

    if (loud) {
      this.loudRun += 1
      this.lastLoudAt = t
      if (!this.speaking && this.loudRun >= this.cfg.onsetFrames) {
        this.speaking = true
        return { edge: "onset", loud }
      }
      return { edge: null, loud }
    }
    this.loudRun = 0
    if (this.speaking && t - this.lastLoudAt >= this.cfg.hangoverMs) {
      this.speaking = false
      return { edge: "offset", loud }
    }
    return { edge: null, loud }
  }

  reset(): void {
    this.speaking = false
    this.floor = null
    this.settling = []
    this.settleFrames = 0
    this.loudRun = 0
    this.lastLoudAt = -Infinity
  }
}

export interface TurnTiming {
  tEnd: number
  tAsr: number
  settle: number
  grace: number
  holdMs: number
  noiseMaxMs: number
  windowMinMs: number
  windowMaxMs: number
  quietDb: number
  tailMs: number
}

// tAsr: a 1.2 s pause plus the 0.92 s worst resume lag measured in the voice lab, plus margin.
export const DEFAULT_TIMING: TurnTiming = {
  tEnd: 1500,
  tAsr: 2600,
  settle: 1000,
  grace: 150,
  holdMs: 8000,
  noiseMaxMs: 600,
  windowMinMs: 1500,
  windowMaxMs: 3000,
  // Room sounds measured 27-40 dB below the question; a softer trailing word is well within 20.
  quietDb: 20,
  // Recorded speech never ran more than 0.6 s past the recognizer's last word.
  tailMs: 1000,
}

export type TurnState = "idle" | "finalizing" | "committing" | "send" | "hold"

export interface SegmentVerdict {
  verdict: "speech" | "noise"
  reason: "result" | "long" | "not-capturing" | "no-result" | "quiet"
  start: number
  end: number
}

interface Segment {
  start: number
  end: number | null
  captured: boolean
  heard: boolean
  peak?: number
  words?: boolean
}

/**
 * Decides when a spoken turn is over. Meter mode waits for measured silence, so a resumed word
 * cancels the end within a frame instead of after the recognizer's lag. Without a meter, or when
 * the meter never heard speech in this turn, it falls back to time since the last recognition result.
 *
 * A short sound is only taken as noise after the recognizer has had `windowMs()` to hear words in
 * it; until then it blocks the end, and as noise it never restarts the silence timer.
 */
export class TurnDetector {
  useMeter = false
  onVerdict: ((v: SegmentVerdict) => void) | null = null
  private hasText = false
  private lastResultAt = -Infinity
  private lastIsFinal = false
  private lastEventAt = -Infinity
  private silenceSince: number | null = null
  private speechSeen = false
  private isCapturing = true
  private current: Segment | null = null
  private pending: Segment[] = []
  private slowestLag = 0
  private level: number | null = null
  private words = 0
  private tail: { end: number; words: number } | null = null

  constructor(private timing: TurnTiming = DEFAULT_TIMING) {}

  /** The loudest sound in this turn that carried the user's words. */
  speechLevel(): number | null {
    return this.level
  }

  windowMs(): number {
    const { windowMinMs, windowMaxMs } = this.timing
    return Math.min(windowMaxMs, Math.max(windowMinMs, 2 * this.slowestLag))
  }

  /** True while sound ran on past the last word and the late words haven't come. */
  unheardTail(): boolean {
    return this.tail !== null
  }

  result(t: number, isFinal: boolean, hasText: boolean, words = hasText ? 1 : 0): void {
    this.hasText ||= hasText
    this.words = words
    if (this.tail && words > this.tail.words) this.tail = null
    this.lastResultAt = t
    this.lastIsFinal = isFinal
    this.lastEventAt = Math.max(this.lastEventAt, t)
    if (this.current && !this.current.heard) {
      this.current.heard = true
      this.slowestLag = Math.max(this.slowestLag, t - this.current.start)
    }
    if (this.current) this.current.words ||= hasText
    for (const seg of this.pending) {
      this.slowestLag = Math.max(this.slowestLag, t - seg.start)
      seg.words = hasText
      this.speech(seg, "result")
    }
    this.pending = []
  }

  capturing(_t: number, on: boolean): void {
    this.isCapturing = on
    if (on) return
    if (this.current) this.current.captured = false
    for (const seg of this.pending) this.speech(seg, "not-capturing")
    this.pending = []
  }

  meter(t: number, edge: "onset" | "offset", peakDb?: number): void {
    if (edge === "onset") {
      this.current = { start: t, end: null, captured: this.isCapturing, heard: false }
      this.lastEventAt = Math.max(this.lastEventAt, t)
      return
    }
    const seg = this.current
    this.current = null
    if (!seg) return
    seg.end = t
    seg.peak = peakDb
    if (seg.heard) {
      if (this.hasText && t - this.lastResultAt > this.timing.tailMs) this.tail = { end: t, words: this.words }
      this.speech(seg, "result")
    }
    else if (!seg.captured) this.speech(seg, "not-capturing")
    else if (t - seg.start > this.timing.noiseMaxMs) this.speech(seg, "long")
    else if (this.level !== null && peakDb !== undefined && peakDb <= this.level - this.timing.quietDb) {
      this.onVerdict?.({ verdict: "noise", reason: "quiet", start: seg.start, end: t })
    } else this.pending.push(seg)
  }

  private speech(seg: Segment, reason: SegmentVerdict["reason"]) {
    if (reason === "result" && seg.words && seg.peak !== undefined) this.level = Math.max(this.level ?? -Infinity, seg.peak)
    const end = seg.end ?? seg.start
    this.silenceSince = Math.max(this.silenceSince ?? -Infinity, end)
    this.speechSeen = true
    this.onVerdict?.({ verdict: "speech", reason, start: seg.start, end })
  }

  private expire(now: number) {
    const w = this.windowMs()
    this.pending = this.pending.filter((seg) => {
      const release = (seg.end as number) + w
      if (now < release) return true
      this.lastEventAt = Math.max(this.lastEventAt, release)
      this.onVerdict?.({ verdict: "noise", reason: "no-result", start: seg.start, end: seg.end as number })
      return false
    })
  }

  dueAt(): number | null {
    if (!this.hasText) return null
    if (this.useMeter && this.current) return null
    let due: number
    if (this.useMeter && this.speechSeen && this.silenceSince !== null) {
      const settled = this.lastIsFinal ? this.lastResultAt : this.lastResultAt + this.timing.settle
      due = Math.max(this.silenceSince + this.timing.tEnd, settled)
    } else {
      due = this.lastResultAt + this.timing.tAsr
    }
    const w = this.windowMs()
    const base = due
    // A sound starting after the pause would end the turn anyway, so steady room clicks can't chain the wait.
    for (const seg of this.pending) if (seg.start < base) due = Math.max(due, (seg.end as number) + w)
    if (this.tail) due = Math.max(due, this.tail.end + w)
    return due
  }

  /** Sends once `grace` ms pass with no new event, counted from the due time or the last event. */
  state(now: number): TurnState {
    this.expire(now)
    const due = this.dueAt()
    if (!this.hasText) return "idle"
    const blocked = due === null || now < due
    if (blocked && now >= this.lastResultAt + this.timing.holdMs) return "hold"
    if (due === null || now < due) return "finalizing"
    if (this.tail) return "hold"
    return now >= Math.max(due, this.lastEventAt) + this.timing.grace ? "send" : "committing"
  }

  /**
   * Starts a new turn. A sound still going on carries over. With keepRecentSpeech, speech that
   * ended within tEnd also carries over, so the turn it belonged to keeps meter timing.
   */
  reset(now = -Infinity, opts: { keepRecentSpeech?: boolean } = {}): void {
    this.hasText = false
    this.lastResultAt = -Infinity
    this.lastIsFinal = false
    this.lastEventAt = -Infinity
    this.pending = []
    this.words = 0
    this.tail = null
    const recent = this.silenceSince !== null && now - this.silenceSince < this.timing.tEnd
    this.speechSeen = !!opts.keepRecentSpeech && recent
    if (!this.speechSeen) {
      this.silenceSince = null
      this.level = null
    }
  }
}
