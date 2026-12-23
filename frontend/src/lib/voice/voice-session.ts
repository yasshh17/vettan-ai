import { ContentBlockedError, RateLimitedError, limitTitle } from "@/lib/auth-fetch"
import type { ResearchPayload, StreamEvent } from "@/lib/research-stream"
import { toSpeechText } from "@/lib/speech-text"
import {
  INTERRUPT_WORDS, addsWords, align, classifyInterrupt, commandOf, echoWindow, freshUnexplained, isCancel, locateEcho,
  tokenize, unexplainedStreak, wordsWithOffsets, type EchoAnchor, type WordAt,
} from "./echo-guard"
import { micLevel } from "./orb"
import { chunkSpeech } from "./speech-chunks"
import { DEFAULT_TIMING, SpeechGate, TurnDetector, type TurnTiming } from "./turn-detector"

export type Phase = "listening" | "finalizing" | "committing" | "processing" | "speaking" | "paused"

export interface VoiceSnapshot {
  phase: Phase
  muted: boolean
  micLive: boolean
  micDenied: boolean
  micError: boolean
  meterOn: boolean
  heard: string
  question: string
  sources: number
  answer: string
  showAnswer: boolean
  notice: string
  ambiguous: string | null
  askInstead: string | null
  heardMore: boolean
  uncertain: string | null
  canResume: boolean
}

export interface RecognitionLike {
  continuous: boolean
  interimResults: boolean
  lang: string
  start(): void
  abort(): void
  onstart: ((e: unknown) => void) | null
  onaudiostart?: ((e: unknown) => void) | null
  onresult: ((e: RecognitionEventLike) => void) | null
  onend: ((e: unknown) => void) | null
  onerror: ((e: { error?: string }) => void) | null
}

export interface RecognitionEventLike {
  resultIndex: number
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>
}

export interface PlayerLike {
  src: string
  currentTime: number
  readonly duration: number
  onended: ((e: Event) => void) | null
  play(): Promise<void>
  pause(): void
}

export interface Tuning extends TurnTiming {
  nCand: number
  ratio: number
  windowBackMs: number
  windowAheadMs: number
  pauseTailMs: number
  anchorRunMin: number
  anchorSearchMs: number
  anchorMaxDriftMs: number
  roomTailMs: number
  evidenceMs: number
  lateMs: number
  resumeHoldMs: number
  rewindMs: number
  lateOfferMs: number
  interimStableMs: number
}

export const DEFAULT_TUNING: Tuning = {
  ...DEFAULT_TIMING,
  // 3 unexplained words in a row: no false pauses on recorded speaker echo; commands fire on one.
  nCand: 3,
  ratio: 0.6,
  windowBackMs: 6000,
  // The linear estimate ran 1.2 s behind the audio 6.6 s into a 184 s chunk (2026-12-22 run).
  windowAheadMs: 2000,
  pauseTailMs: 1500,
  anchorRunMin: 3,
  anchorSearchMs: 10000,
  anchorMaxDriftMs: 20000,
  roomTailMs: 150,
  evidenceMs: 200,
  // Echo reached the recognizer up to ~1 s after the audio in the lab and in the 2026-12-21 log.
  lateMs: 1500,
  resumeHoldMs: 10000,
  rewindMs: 1000,
  lateOfferMs: 3000,
  // Experimental, off: judge a still-interim last word once it has stayed the same this long.
  interimStableMs: 0,
}

export interface VoiceDeps {
  createRecognition(): RecognitionLike | null
  startMeter(onFrame: (t: number, db: number) => void): Promise<{ stop(): void } | null>
  player: PlayerLike
  streamResearch(payload: ResearchPayload, signal: AbortSignal): AsyncIterable<StreamEvent>
  fetchSpeech(text: string, signal: AbortSignal): Promise<string>
  /** Loudness 0–1 of the answer audio at its playhead; null while that chunk isn't measured yet. */
  playbackLevel?(): number | null
  revokeUrl(url: string): void
  refreshHistory(): void
  /** Refreshes history and says whether the backend kept this new chat. */
  confirmSaved(chatId: string): Promise<boolean>
  /** The chat voice mode was opened in; its questions are follow-ups there. */
  chatId?: string | null
  onAnswered?(chatId: string, question: string): void
  now(): number
  lang: string
  version?: string
  log(kind: string, data?: Record<string, unknown>): void
  endLog?(): void
  tuning?: Partial<Tuning>
}

type Base = "listening" | "processing" | "speaking" | "paused"

interface Playback {
  chunks: string[]
  words: WordAt[][]
  anchor: EchoAnchor | null
  index: number
  // The chunk the player holds. Lags index while the next chunk is fetched, and echo comes from it.
  loaded: number
  urls: Array<string | undefined>
  fetches: Map<number, Promise<string>>
  abort: AbortController
}

interface PauseState {
  at: number
  from: number
  seen: number
  lateFrom: number | null
  spoken: string
  loudMs: number
  holding: boolean
}

// An older /api/audio speaks this before every chunk. Adding it to the echo window near a chunk's
// start explains that echo too, whichever of the frontend or the backend is deployed first.
const AUDIO_INTRO = "Here is your Vettan AI research report."

const TICK_MS = 20
const RAPID_END_MS = 2000
const MAX_RAPID_ENDS = 5

export function researchErrorMessage(err: unknown, feature = "Research"): string {
  if (err instanceof RateLimitedError) return `${limitTitle(err, feature)}. ${err.message}`
  if (err instanceof ContentBlockedError) return err.message
  return feature === "Audio" ? "Couldn't play the answer." : "Couldn't research that. Try again."
}

/**
 * One open voice-mode screen. Every async continuation checks the session, turn and recognition
 * generation it started under, so nothing from a closed, cancelled or replaced turn acts later.
 */
export class VoiceSession {
  private readonly t: Tuning
  private snap: VoiceSnapshot = {
    phase: "listening", muted: false, micLive: false, micDenied: false, micError: false, meterOn: false,
    heard: "", question: "", sources: 0, answer: "", showAnswer: false, notice: "", ambiguous: null, askInstead: null,
    heardMore: false, uncertain: null, canResume: false,
  }
  private listeners = new Set<() => void>()
  private disposed = false
  private base: Base = "listening"

  private rec: RecognitionLike | null = null
  private gen = 0
  private recStartedAt = 0
  private awaitingStart = false
  private capturingNow = false
  private clipped = false
  private clippedPeak: number | null = null
  private gapSound: { start: number; end: number | null; peak: number } | null = null
  private livePeak: string[][] = []
  private holdingTurn = false
  private sentGen = -1
  private sentGenText = ""
  private sentCarry = ""
  private lastFinal = false
  private tailTok = ""
  private tailSince = 0
  private segStart = 0
  private segPeak = -Infinity
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private rapidEnds: number[] = []
  private results: Array<{ text: string; isFinal: boolean }> = []
  private carry = ""
  private checked = 0
  private streak = 0
  private lastSendAt = 0

  private meter: { stop(): void } | null = null
  private meterGen = 0
  private lastDb = -Infinity
  private gate = new SpeechGate()
  private detector: TurnDetector
  private tick: ReturnType<typeof setInterval> | null = null

  private turnId = 0
  private chatId: string | null = null
  private marks = 0
  private turnAbort: AbortController | null = null
  private playback: Playback | null = null
  private pause: PauseState | null = null
  private holdTimer: ReturnType<typeof setTimeout> | null = null

  constructor(private deps: VoiceDeps) {
    this.chatId = deps.chatId ?? null
    this.t = { ...DEFAULT_TUNING, ...deps.tuning }
    this.detector = new TurnDetector(this.t)
    this.detector.onVerdict = (v) => this.deps.log("segment", { ...v })
    this.detector.capturing(0, false)
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  getSnapshot = () => this.snap

  /** For the orb, read every animation frame: the answer audio while speaking, the mic otherwise. */
  level(): number {
    if (this.base === "speaking") return this.deps.playbackLevel?.() ?? 0.5
    if (this.base === "processing" || this.snap.muted || !this.meter) return 0
    return micLevel(this.lastDb, this.gate.noiseFloor)
  }

  private patch(next: Partial<VoiceSnapshot>) {
    if (this.disposed) return
    this.snap = { ...this.snap, ...next }
    for (const fn of this.listeners) fn()
  }

  private setBase(base: Base) {
    this.base = base
    this.patch({ phase: base })
  }

  async start(): Promise<void> {
    this.deps.log("open", { lang: this.deps.lang, version: this.deps.version ?? "dev", tuning: this.t })
    this.startRecognition()
    this.tick = setInterval(() => this.onTick(), TICK_MS)
    await this.startMeter()
  }

  private async startMeter() {
    const gen = ++this.meterGen
    const meter = await this.deps.startMeter((t, db) => this.onFrame(t, db)).catch(() => null)
    // A mute, unmute or close while the mic was opening makes this meter stale.
    if (gen !== this.meterGen || this.disposed || this.snap.muted) {
      meter?.stop()
      return
    }
    this.meter = meter
    this.detector.useMeter = !!meter
    this.patch({ meterOn: !!meter })
    this.deps.log("meter", { on: !!meter })
  }

  private stopMeter() {
    this.meterGen += 1
    this.meter?.stop()
    this.meter = null
  }

  dispose(): void {
    if (this.disposed) return
    this.deps.log("close")
    this.deps.endLog?.()
    this.disposed = true
    this.turnAbort?.abort()
    this.dropPlayback()
    this.gen += 1
    this.turnId += 1
    const rec = this.rec
    this.rec = null
    try {
      rec?.abort()
    } catch {}
    if (this.restartTimer) clearTimeout(this.restartTimer)
    if (this.tick) clearInterval(this.tick)
    this.stopMeter()
    this.deps.player.onended = null
    this.listeners.clear()
  }

  private startRecognition() {
    if (this.disposed || this.snap.muted || this.snap.micDenied || this.rec) return
    const rec = this.deps.createRecognition()
    if (!rec) {
      this.patch({ micError: true, notice: "Speech recognition isn't available in this browser. Use Chrome, Edge or Safari." })
      return
    }
    const g = ++this.gen
    this.rec = rec
    this.setCapturing(false)
    this.awaitingStart = true
    this.clipped = false
    this.recStartedAt = this.deps.now()
    rec.continuous = true
    rec.interimResults = true
    rec.lang = this.deps.lang
    // Capture begins ~200 ms after onstart (measured); words in that gap are never transcribed.
    const captured = () => {
      if (this.stale(g) || !this.awaitingStart) return
      this.awaitingStart = false
      this.setCapturing(true)
    }
    rec.onaudiostart = captured
    rec.onstart = () => {
      if (this.stale(g)) return
      setTimeout(captured, 400)
      this.patch({ micLive: true })
      this.deps.log("rec-start", { gen: g })
    }
    rec.onresult = (e) => {
      if (this.stale(g)) return this.onLateResult(g, e)
      this.onResult(e)
    }
    rec.onerror = (e) => {
      if (this.stale(g)) return
      this.deps.log("rec-error", { gen: g, error: e.error })
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        this.patch({ micDenied: true, micLive: false, notice: "Microphone access is blocked. Allow it in the browser's site settings." })
      }
    }
    rec.onend = () => {
      if (this.stale(g)) return
      // Chrome ends sessions on its own; the words of an unfinished turn carry into the next one.
      this.carry = this.turnText()
      this.results = []
      this.livePeak = []
      this.rec = null
      this.setCapturing(false)
      this.patch({ micLive: false })
      this.deps.log("rec-end", { gen: g })
      this.scheduleRestart()
    }
    try {
      rec.start()
    } catch (err) {
      this.deps.log("rec-start-failed", { error: String(err) })
      this.rec = null
      this.scheduleRestart()
    }
  }

  private stale(g: number) {
    return this.disposed || g !== this.gen
  }

  private setCapturing(on: boolean) {
    if (this.capturingNow === on) return
    this.capturingNow = on
    this.detector.capturing(this.deps.now(), on)
  }

  /**
   * Results from an earlier generation never join or start a request. One that arrives soon after
   * a send and adds words to it is offered as "Heard more", behind a cost-labelled tap.
   */
  private onLateResult(g: number, e: RecognitionEventLike) {
    const sinceSend = this.deps.now() - this.lastSendAt
    const text = Array.from(e.results, (r) => r[0].transcript.trim()).filter(Boolean).join(" ")
    this.deps.log("quarantined", { gen: g, sinceSend, text })
    if (g !== this.sentGen) return
    const offer =
      this.base === "processing" && sinceSend <= this.t.lateOfferMs && addsWords(this.sentGenText, text, this.t.ratio)
    this.deps.log("late-after-send", { gen: g, sinceSend, text, offered: offer })
    if (offer) this.patch({ askInstead: [this.sentCarry, text].filter(Boolean).join(" "), heardMore: true })
  }

  private stopRecognition() {
    const rec = this.rec
    this.rec = null
    this.gen += 1
    this.setCapturing(false)
    try {
      rec?.abort()
    } catch {}
    this.patch({ micLive: false })
  }

  /** Old-generation results are quarantined from here on, so a late final can't join the next turn. */
  private restartGeneration(reason: string) {
    this.deps.log("new-gen", { reason })
    this.stopRecognition()
    this.clearTurn()
    this.patch({ heard: "", uncertain: null })
    this.startRecognition()
  }

  private scheduleRestart() {
    if (this.disposed || this.snap.muted || this.snap.micDenied || this.restartTimer) return
    const now = this.deps.now()
    const rapid = now - this.recStartedAt < RAPID_END_MS
    if (rapid) this.rapidEnds = [...this.rapidEnds.filter((t) => now - t < 60_000), now]
    if (this.rapidEnds.length > MAX_RAPID_ENDS) {
      this.patch({ micError: true, notice: "The microphone keeps stopping. Tap Retry." })
      return
    }
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      this.startRecognition()
    }, rapid ? 1000 : 250)
  }

  retryMic(): void {
    this.deps.log("tap", { action: "retryMic" })
    this.rapidEnds = []
    this.patch({ micError: false, notice: "" })
    this.startRecognition()
  }

  toggleMute(): void {
    this.deps.log("tap", { action: "toggleMute" })
    if (this.snap.micDenied) return
    if (!this.snap.muted) {
      this.patch({ muted: true })
      if (this.restartTimer) clearTimeout(this.restartTimer)
      this.restartTimer = null
      this.stopRecognition()
      this.clearTurn()
      this.stopMeter()
      this.detector.useMeter = false
      this.gate.reset()
      if (this.pause && !this.pause.holding) this.holdAmbiguous("")
      this.patch({ heard: "", meterOn: false })
      return
    }
    this.patch({ muted: false })
    this.startRecognition()
    void this.startMeter()
  }

  private onFrame(t: number, db: number) {
    if (this.disposed || this.snap.muted) return
    this.lastDb = db
    const { edge, loud } = this.gate.push(t, db)
    if (loud) this.segPeak = Math.max(this.segPeak, db)
    if (edge === "onset") {
      this.segStart = t
      this.segPeak = db
      if (!this.capturingNow && this.base === "listening") this.gapSound = { start: t, end: null, peak: db }
    } else if (edge === "offset" && this.gapSound && this.gapSound.end === null) {
      this.gapSound.end = t
      this.gapSound.peak = this.segPeak
    }
    if (edge) {
      this.detector.meter(t, edge, edge === "offset" ? this.segPeak : undefined)
      const segment = edge === "offset" ? { peak: Math.round(this.segPeak), ms: Math.round(t - this.segStart) } : {}
      this.deps.log("meter-edge", { edge, db: Math.round(db), capturing: this.capturingNow, ...segment })
    }
    if (this.pause && loud && t >= this.pause.at + this.t.roomTailMs) this.pause.loudMs += TICK_MS
  }

  private onResult(e: RecognitionEventLike) {
    const now = this.deps.now()
    this.results = Array.from(e.results, (r) => ({ text: r[0].transcript, isFinal: r.isFinal }))
    this.results.forEach((r, i) => {
      const tokens = tokenize(r.text)
      if (!r.isFinal && tokens.length > (this.livePeak[i]?.length ?? 0)) this.livePeak[i] = tokens
    })
    const last = this.results[this.results.length - 1]
    this.lastFinal = !!last?.isFinal
    this.deps.log("result", {
      gen: this.gen, index: e.resultIndex, isFinal: last?.isFinal, text: last?.text, base: this.base, ...this.position(),
    })
    if (this.base === "speaking") {
      // Words here are mostly echo; they still show the meter that a sound carried words.
      this.detector.result(now, this.lastFinal, false)
      this.checkCandidate(this.lastFinal, now)
      return
    }
    this.notePauseWords(now)
    const text = this.turnText()
    if (this.base === "listening") this.noteGapSound(now)
    this.detector.result(now, this.lastFinal, text.length > 0, tokenize(text).length)
    this.patch({ heard: text, ...(this.holdingTurn ? { uncertain: text } : {}) })
  }

  /** Words starting soon after sound the recognizer couldn't hear probably lost their start. */
  private noteGapSound(now: number) {
    const gap = this.gapSound
    if (!gap) return
    this.gapSound = null
    const near = gap.end === null || now - gap.end <= this.detector.windowMs()
    this.deps.log("gap-sound", { start: gap.start, end: gap.end, clipped: near })
    if (near) {
      this.clipped = true
      this.clippedPeak = gap.end === null ? null : gap.peak
    }
  }

  private position() {
    const pb = this.playback
    if (!pb || (this.base !== "speaking" && this.base !== "paused")) return {}
    const player = this.deps.player
    const w = this.echo()
    return {
      chunk: pb.loaded, pos: player.currentTime, dur: player.duration,
      linear: w ? Math.round(w.linear) : null,
      anchored: w && w.anchored !== null ? Math.round(w.anchored) : null,
      anchorAge: pb.anchor && pb.anchor.chunk === pb.loaded ? +(player.currentTime - pb.anchor.audioTime).toFixed(2) : null,
    }
  }

  private turnText() {
    return [this.carry, ...this.results.map((r) => r.text.trim())].filter(Boolean).join(" ")
  }

  private clearTurn() {
    this.detector.reset(this.deps.now())
    this.results = []
    this.livePeak = []
    this.carry = ""
    this.checked = 0
    this.streak = 0
    this.tailTok = ""
    this.holdingTurn = false
  }

  private onTick() {
    if (this.disposed) return
    const now = this.deps.now()
    const gap = this.gapSound
    if (gap && gap.end !== null && now > gap.end + this.detector.windowMs()) {
      this.gapSound = null
      this.deps.log("gap-sound", { start: gap.start, end: gap.end, clipped: false })
      // A maybe-lost word mustn't hide a limit or error the user hasn't read yet.
      const replaceable = this.snap.notice === "" || this.snap.notice === "I'm listening."
      if (this.base === "listening" && replaceable) this.patch({ notice: "If you said something, please say it again." })
    }
    if (this.base === "speaking" && this.t.interimStableMs > 0 && this.tailTok) this.checkCandidate(this.lastFinal, now)
    if (this.holdingTurn) return
    const state = this.detector.state(now)
    if (state === "hold") return this.onUncertain()
    if (state === "send") {
      this.onTurnEnd()
      return
    }
    if (this.base === "listening") {
      const phase: Phase = state === "committing" ? "committing" : state === "finalizing" ? "finalizing" : "listening"
      if (phase !== this.snap.phase) this.patch({ phase })
    }
  }

  /** Sound kept going with no words for holdMs: the recognizer may have stalled, so never auto-send. */
  private onUncertain() {
    const text = this.turnText()
    this.deps.log("uncertain", { base: this.base, text, tail: this.detector.unheardTail() })
    if (this.base === "processing") {
      this.patch({ askInstead: text, heardMore: false })
      this.restartGeneration("uncertain")
      return
    }
    if (this.base === "paused" && this.pause && !this.pause.holding) {
      this.holdAmbiguous(this.heardSincePause() || text)
      return
    }
    this.holdingTurn = true
    this.patch({ uncertain: text, notice: "I may have missed some of that." })
  }

  /**
   * Chrome sometimes replaces words its live text showed with a shorter final ("Okay in" became
   * "2026"); the lost words leave no other signal, so such a turn is never sent automatically.
   */
  private droppedWords(): boolean {
    return this.results.some((r, i) => {
      const peak = this.livePeak[i]
      if (!r.isFinal || !peak) return false
      const final = tokenize(r.text)
      const settled = peak.slice(0, -1)
      return final.length < peak.length && settled.length > 0 && align(settled, final, this.t.ratio).length < settled.length / 2
    })
  }

  private holdDropped(text: string) {
    this.deps.log("dropped", { base: this.base, text, live: this.livePeak.map((t) => t.join(" ")) })
    this.holdingTurn = true
    // A held pause keeps only its Resume button, so the screen offers one Ask this.
    const ambiguous = this.snap.ambiguous === null ? null : ""
    this.patch({ uncertain: text, notice: "I may have missed some of that.", ambiguous })
  }

  askUncertain(): void {
    this.deps.log("tap", { action: "askUncertain" })
    const text = this.snap.uncertain
    if (!text) return
    this.holdingTurn = false
    this.send(text)
  }

  dismissUncertain(): void {
    this.deps.log("tap", { action: "dismissUncertain" })
    this.holdingTurn = false
    this.patch({ uncertain: null, notice: "" })
    this.restartGeneration("dismiss")
  }

  private onTurnEnd() {
    const text = this.turnText()
    this.deps.log("turn-end", { base: this.base, text })
    if (text.length < 2) {
      this.restartGeneration("empty-turn")
      return
    }
    switch (this.base) {
      case "listening": {
        const level = this.detector.speechLevel()
        if (this.clipped && this.clippedPeak !== null && level !== null && this.clippedPeak <= level - this.t.quietDb) {
          this.deps.log("gap-sound", { quiet: true, peak: this.clippedPeak, level })
          this.clipped = false
        }
        if (this.clipped) {
          this.patch({ notice: "Didn't catch the start. Say that again?" })
          this.restartGeneration("clipped")
          return
        }
        const command = commandOf(text)
        if (command === "resume" && this.playback) return this.resumePlayback()
        if (command) {
          this.patch({ notice: "I'm listening." })
          this.restartGeneration("command")
          return
        }
        if (this.droppedWords()) return this.holdDropped(text)
        this.send(text, true)
        return
      }
      case "processing": {
        if (isCancel(text)) return this.cancel()
        if (commandOf(text)) {
          this.restartGeneration("command")
          return
        }
        this.patch({ askInstead: text })
        this.restartGeneration("ask-instead")
        return
      }
      case "paused":
        this.classifyPause(text)
        return
      case "speaking":
        this.restartGeneration("speaking")
    }
  }

  /** spokenTurn: the text is this generation's own words, so its late results may be offered. */
  private send(text: string, spokenTurn = false) {
    this.dropPlayback()
    this.turnAbort?.abort()
    const id = ++this.turnId
    const abort = new AbortController()
    this.turnAbort = abort
    this.pause = null
    this.lastSendAt = this.deps.now()
    this.sentGen = spokenTurn ? this.gen : -1
    this.sentCarry = this.carry
    this.sentGenText = this.results.map((r) => r.text.trim()).filter(Boolean).join(" ")
    this.deps.log("send", { turn: id, text, chat: this.chatId })
    this.setBase("processing")
    this.patch({
      question: text, sources: 0, answer: "", showAnswer: false, notice: "", ambiguous: null, askInstead: null,
      heardMore: false, uncertain: null,
    })
    this.restartGeneration("send")
    void this.runResearch(id, text, abort.signal)
  }

  private current(id: number) {
    return !this.disposed && id === this.turnId
  }

  private async runResearch(id: number, query: string, signal: AbortSignal) {
    let answer = ""
    try {
      const followUp = this.chatId ? { session_id: this.chatId, is_followup: true } : {}
      const stream = this.deps.streamResearch(
        { query, max_iterations: 25, use_cache: true, source: "voice", ...followUp },
        signal
      )
      for await (const event of stream) {
        if (!this.current(id)) return
        if (event.type === "token") answer += event.text
        else if (event.type === "sources") this.patch({ sources: event.sources_count })
        else if (event.type === "blocked") return this.finishTurn(event.message)
        else if (event.type === "error") return this.finishTurn("Couldn't research that. Try again.")
        else if (event.type === "done") {
          this.deps.log("done", { turn: id, chars: answer.length })
          if (this.chatId) {
            this.deps.refreshHistory()
            this.deps.onAnswered?.(this.chatId, query)
          } else {
            void this.adoptChat(event.session_id, query)
          }
          this.speak(id, answer)
          return
        }
      }
      if (this.current(id)) this.finishTurn("Couldn't research that. Try again.")
    } catch (err) {
      if (!this.current(id) || signal.aborted) return
      this.deps.log("research-error", { error: String(err) })
      this.finishTurn(researchErrorMessage(err))
    }
  }

  // Saving runs after the stream ends; a chat that didn't save would 404 every follow-up.
  private async adoptChat(chatId: string, query: string) {
    const saved = await this.deps.confirmSaved(chatId)
    this.deps.log("saved", { chat: chatId, saved })
    if (!saved || this.disposed || this.chatId) return
    this.chatId = chatId
    this.deps.onAnswered?.(chatId, query)
  }

  private finishTurn(notice: string) {
    this.turnAbort = null
    this.setBase("listening")
    this.patch({ notice })
  }

  cancel(): void {
    this.deps.log("tap", { action: "cancel" })
    if (this.base !== "processing") return
    this.deps.log("cancel", { turn: this.turnId })
    this.turnAbort?.abort()
    this.turnId += 1
    this.finishTurn("Cancelled. Anything already finished stays in history.")
    this.restartGeneration("cancel")
  }

  askInstead(): void {
    this.deps.log("tap", { action: "askInstead" })
    const text = this.snap.askInstead
    if (text) this.send(text)
  }

  /** Debug recordings only: the tester presses M as they start speaking, for the voice eval's labels. */
  mark(): void {
    this.marks += 1
    this.deps.log("mark", { n: this.marks })
  }

  dismissAskInstead(): void {
    this.deps.log("tap", { action: "dismissAskInstead" })
    this.patch({ askInstead: null, heardMore: false })
  }

  private speak(id: number, answer: string) {
    const chunks = chunkSpeech(toSpeechText(answer))
    if (!chunks.length) return this.finishTurn("")
    this.turnAbort = null
    this.playback = {
      chunks, words: chunks.map(wordsWithOffsets), anchor: null, index: 0, loaded: 0, urls: [], fetches: new Map(), abort: new AbortController(),
    }
    this.deps.log("speak", { chunks })
    this.setBase("speaking")
    this.patch({ answer, heard: "" })
    this.restartGeneration("speak")
    void this.playChunk(this.playback, 0, id)
  }

  private fetchChunk(pb: Playback, i: number): Promise<string> {
    let pending = pb.fetches.get(i)
    if (!pending) {
      pending = this.deps.fetchSpeech(pb.chunks[i], pb.abort.signal).then((url) => {
        if (pb !== this.playback) {
          this.deps.revokeUrl(url)
          throw new DOMException("Stale chunk", "AbortError")
        }
        pb.urls[i] = url
        return url
      })
      pb.fetches.set(i, pending)
    }
    return pending
  }

  private async playChunk(pb: Playback, i: number, id: number) {
    pb.index = i
    let url: string
    try {
      url = await this.fetchChunk(pb, i)
    } catch (err) {
      if (pb === this.playback && this.current(id)) this.audioFailed(err)
      return
    }
    if (pb !== this.playback || this.disposed) return
    const player = this.deps.player
    player.src = url
    pb.loaded = i
    player.onended = () => {
      if (pb !== this.playback) return
      this.deps.log("chunk-end", { chunk: i })
      this.deps.revokeUrl(url)
      pb.urls[i] = undefined
      if (i + 1 < pb.chunks.length) void this.playChunk(pb, i + 1, id)
      else this.finishSpeaking()
    }
    if (i + 1 < pb.chunks.length) this.fetchChunk(pb, i + 1).catch(() => {})
    if (this.base !== "speaking") return
    this.deps.log("play", { chunk: i })
    try {
      await player.play()
    } catch (err) {
      this.playFailed(pb, err)
    }
  }

  // Pausing a play() that hasn't started rejects it; that's our own pause, not a broken answer.
  private playFailed(pb: Playback, err: unknown) {
    if (pb === this.playback && this.base === "speaking") this.audioFailed(err)
  }

  private audioFailed(err: unknown) {
    this.deps.log("audio-error", { error: String(err) })
    const answer = this.snap.answer
    this.dropPlayback()
    this.pause = null
    this.setBase("listening")
    this.patch({ answer, showAnswer: true, notice: researchErrorMessage(err, "Audio") })
    this.restartGeneration("audio-error")
  }

  private finishSpeaking() {
    this.dropPlayback()
    this.setBase("listening")
    this.restartGeneration("spoken")
  }

  private dropPlayback() {
    const pb = this.playback
    if (this.holdTimer) clearTimeout(this.holdTimer)
    this.holdTimer = null
    if (!pb) return
    this.playback = null
    pb.abort.abort()
    for (const url of pb.urls) if (url) this.deps.revokeUrl(url)
    const player = this.deps.player
    player.onended = null
    player.pause()
    player.src = ""
    this.patch({ canResume: false })
  }

  private echo(extraAheadMs = 0) {
    const pb = this.playback
    if (!pb) return null
    const player = this.deps.player
    return echoWindow({
      text: pb.chunks[pb.loaded] ?? "",
      prev: pb.chunks[pb.loaded - 1] ?? "",
      chunk: pb.loaded,
      currentTime: player.currentTime,
      duration: player.duration,
      anchor: pb.anchor,
      backMs: this.t.windowBackMs,
      aheadMs: this.t.windowAheadMs + extraAheadMs,
      maxDriftMs: this.t.anchorMaxDriftMs,
    })
  }

  private spokenWindow(extraAheadMs = 0): string {
    const w = this.echo(extraAheadMs)
    if (!w) return ""
    const intro = this.deps.player.currentTime * 1000 <= this.t.windowBackMs ? AUDIO_INTRO : ""
    return `${intro} ${w.text}`.trim()
  }

  /** Moves the anchor to where a run of echo words matches this chunk, near the current estimate. */
  private updateAnchor(tokens: string[], lastIsFinal: boolean) {
    const pb = this.playback
    const w = this.echo()
    if (!pb || !w) return
    const text = pb.chunks[pb.loaded] ?? ""
    const duration = this.deps.player.duration
    const cps = Number.isFinite(duration) && duration > 0 ? text.length / duration : 15
    const recent = tokens.slice(lastIsFinal ? -8 : -9, lastIsFinal ? undefined : -1)
    const center = w.anchored ?? w.linear
    const char = locateEcho(recent, pb.words[pb.loaded] ?? [], center, (this.t.anchorSearchMs / 1000) * cps, this.t.ratio, this.t.anchorRunMin)
    if (char !== null) pb.anchor = { chunk: pb.loaded, char, audioTime: this.deps.player.currentTime }
  }

  private checkCandidate(lastIsFinal: boolean, now: number) {
    const tokens = tokenize(this.turnText())
    const tail = tokens[tokens.length - 1] ?? ""
    if (tail !== this.tailTok) {
      this.tailTok = tail
      this.tailSince = now
    }
    const stable = this.t.interimStableMs > 0 && !!tail && now - this.tailSince >= this.t.interimStableMs
    const judgeLast = lastIsFinal || stable
    this.updateAnchor(tokens, lastIsFinal)
    const spokenText = this.spokenWindow()
    const { fresh, explained, checkedNow, from } = freshUnexplained(tokens, this.checked, judgeLast, tokenize(spokenText), this.t.ratio)
    this.checked = checkedNow
    const { streak, peak } = unexplainedStreak(this.streak, explained)
    this.streak = streak
    if (peak >= this.t.nCand || fresh.some((w) => INTERRUPT_WORDS.has(w))) {
      this.deps.log("candidate", { fresh, streak: peak, spoken: spokenText })
      // Words already played reach the recognizer up to ~1 s after a pause; the frozen window must hold them.
      this.pauseForUser(from, this.spokenWindow(this.t.pauseTailMs), now)
    }
  }

  private pauseForUser(from: number, spoken: string, now: number) {
    this.deps.player.pause()
    const seen = tokenize(this.turnText()).length
    this.pause = { at: now, from, seen, lateFrom: null, spoken, loudMs: 0, holding: false }
    this.setBase("paused")
    this.detector.reset(now, { keepRecentSpeech: true })
    const last = this.results[this.results.length - 1]
    this.detector.result(now, !!last?.isFinal, true)
  }

  /** Word positions only count once: a final that rewrites echo words doesn't make them late. */
  private notePauseWords(now: number) {
    const p = this.pause
    if (!p || p.holding) return
    const count = tokenize(this.turnText()).length
    if (count <= p.seen) return
    if (p.lateFrom === null && now >= p.at + this.t.lateMs) p.lateFrom = p.seen
    p.seen = count
  }

  private heardSincePause(): string {
    return this.pause ? tokenize(this.turnText()).slice(this.pause.from).join(" ") : ""
  }

  private classifyPause(text: string) {
    const p = this.pause
    if (!p) return this.restartGeneration("no-pause")
    if (p.holding) {
      const command = commandOf(text)
      if (command === "resume") return this.resumePlayback()
      if (command === "stop") return this.stopPlayback()
      if (this.droppedWords()) return this.holdDropped(text)
      this.send(text, true)
      return
    }
    const heard = this.heardSincePause()
    const evidence = this.snap.meterOn && p.loudMs >= this.t.evidenceMs
    const lateFrom = p.lateFrom === null ? undefined : Math.max(0, p.lateFrom - p.from)
    const result = classifyInterrupt({ heard, spoken: p.spoken, evidence, ratio: this.t.ratio, lateFrom })
    this.deps.log("classify", { ...result, heard, spoken: p.spoken, loudMs: p.loudMs, evidence, lateFrom })
    switch (result.outcome) {
      case "echo":
      case "resume":
        return this.resumePlayback()
      case "stop":
        return this.stopPlayback()
      case "ask":
        this.send(result.question)
        return
      case "ambiguous":
        this.holdAmbiguous(result.question || result.user)
    }
  }

  private holdAmbiguous(text: string) {
    if (!this.pause) return
    this.pause.holding = true
    this.patch({ ambiguous: text, heard: "" })
    this.restartGeneration("ambiguous")
  }

  private resumePlayback() {
    const pb = this.playback
    this.pause = null
    this.patch({ ambiguous: null, canResume: false, notice: "" })
    if (this.holdTimer) clearTimeout(this.holdTimer)
    this.holdTimer = null
    if (!pb) {
      this.setBase("listening")
      return
    }
    const player = this.deps.player
    player.currentTime = Math.max(0, player.currentTime - this.t.rewindMs / 1000)
    this.setBase("speaking")
    this.restartGeneration("resume")
    if (pb.urls[pb.index]) {
      player.play().catch((err) => this.playFailed(pb, err))
    }
  }

  /** Stops speaking but keeps the answer for resumeHoldMs, so a wrong stop can be undone. */
  private stopPlayback() {
    if (!this.playback) return
    this.deps.player.pause()
    this.pause = null
    this.setBase("listening")
    this.patch({ ambiguous: null, canResume: true, notice: "I'm listening." })
    if (this.holdTimer) clearTimeout(this.holdTimer)
    this.holdTimer = setTimeout(() => this.dropPlayback(), this.t.resumeHoldMs)
    this.restartGeneration("stop")
  }

  /** Stop button, orb tap or Space. */
  interrupt(): void {
    this.deps.log("tap", { action: "interrupt" })
    if (this.base === "speaking" || this.base === "paused") {
      this.deps.log("interrupt", { base: this.base })
      this.stopPlayback()
    }
  }

  resume(): void {
    this.deps.log("tap", { action: "resume" })
    if (this.playback && (this.base === "paused" || this.snap.canResume)) this.resumePlayback()
  }

  askThis(): void {
    this.deps.log("tap", { action: "askThis" })
    const text = this.snap.ambiguous
    if (text) this.send(text)
  }
}
