// Plays a recording's inputs into a real VoiceSession on fake time and collects what it decides.
// Open loop: the recording can't say what the recognizer would have heard after a different
// decision, so everything after the first divergence is flagged.
import { vi } from "vitest"
import type { StreamEvent } from "@/lib/research-stream"
import type { Tuning } from "@/lib/voice/voice-session"
import { harness, type FakeRec } from "../harness"
import { decisionsOf, type Decision, type Input, type LogEntry, type Recording } from "./recording"

// Capture starts ~210 ms after onstart (measured in the voice lab).
const AUDIO_START_MS = 210
const SEND_MATCH_MS = 5000
const ANSWER_WAIT_MS = 10_000
const TAIL_MS = 5000

/** The session also reports interim phases (finalizing, committing) between these. */
export type Phase = "listening" | "processing" | "speaking" | "paused" | (string & {})

export interface ReplayResult {
  decisions: Decision[]
  log: LogEntry[]
  /** Time spent speaking or paused mid-answer. */
  playbackMs: number
  phases: Array<{ t: number; phase: Phase }>
  /** Time of the first decision that differs from the recording's, if it has decisions. */
  divergedAt: number | null
  undelivered: number
}

export function phaseAt(phases: ReplayResult["phases"], t: number): Phase {
  let phase: Phase = "listening"
  for (const p of phases) {
    if (p.t > t) break
    phase = p.phase
  }
  return phase
}

export async function replay(recording: Recording, opts: { tuning?: Partial<Tuning> } = {}): Promise<ReplayResult> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"], now: 0 })
  try {
    return await run(recording, opts)
  } finally {
    vi.useRealTimers()
  }
}

async function run(recording: Recording, opts: { tuning?: Partial<Tuning> }): Promise<ReplayResult> {
  const h = harness({ meter: recording.meta.meter, tuning: opts.tuning })
  h.startDelay.audioMs = AUDIO_START_MS
  const inputs = [...recording.inputs].sort((a, b) => a.t - b.t)
  const start = Math.min(0, inputs[0]?.t ?? 0)
  vi.setSystemTime(start)

  let base = 0
  let baseAt = 0
  let playing = false
  Object.defineProperty(h.player, "currentTime", {
    get: () => base + (playing ? (Date.now() - baseAt) / 1000 : 0),
    set: (v: number) => {
      base = v
      baseAt = Date.now()
    },
  })
  h.player.play.mockImplementation(async () => {
    base = h.player.currentTime
    baseAt = Date.now()
    playing = true
  })
  h.player.pause.mockImplementation(() => {
    base = h.player.currentTime
    playing = false
  })

  const phases: ReplayResult["phases"] = []
  h.session.subscribe(() => {
    const phase = h.session.getSnapshot().phase as Phase
    if (phases.at(-1)?.phase !== phase) phases.push({ t: Date.now(), phase })
  })

  const recordedSends = recording.decisions.filter((d) => d.kind === "send")
  const matchedSends = new Set<Decision>()
  const waiting: number[] = []
  let early: Extract<Input, { type: "answer" }> | null = null
  let replied = 0
  let undelivered = 0

  const reply = (i: number, events: StreamEvent[]) => {
    h.research[i].reply(events)
    replied = Math.max(replied, i + 1)
  }
  const answer = (i: number, x: Extract<Input, { type: "answer" }>) =>
    reply(i, [
      { type: "token", text: x.text ?? x.chunks.join(" ") },
      { type: "done", session_id: "replay", citations: [], metadata: {} },
    ])
  const settleSends = () => {
    for (let i = replied; i < h.research.length; i++) {
      if (waiting.includes(i)) continue
      const now = Date.now()
      const query = h.research[i].query
      const recorded = recordedSends.find(
        (d) => !matchedSends.has(d) && d.key === query && Math.abs(d.t - now) <= SEND_MATCH_MS
      )
      const answerSoon = inputs.some((x) => x.type === "answer" && x.t >= now && x.t - now <= ANSWER_WAIT_MS)
      if (recorded) matchedSends.add(recorded)
      // The replayed send can land just after the recording's answer; it still gets that answer.
      if (early && now - early.t <= SEND_MATCH_MS && (recorded || !recordedSends.length)) {
        answer(i, early)
        early = null
      } else if (recorded || (!recordedSends.length && answerSoon)) waiting.push(i)
      else reply(i, [{ type: "blocked", message: "" }])
    }
  }

  const fakeOf = new Map<number, { fake: FakeRec; offset: number; maxIndex: number }>()
  const deliver = (x: Extract<Input, { type: "result" }>) => {
    const live = h.live()
    let m = fakeOf.get(x.rec)
    // A result Chrome had already started belongs to the recognizer that started it, even after
    // the app replaced that one: the app must quarantine it, as it would live.
    if (m && m.fake !== live && x.index <= m.maxIndex) return m.fake.emitAt(x.index - m.offset, x.text, x.isFinal)
    if (!live) {
      undelivered += 1
      return
    }
    if (!m || m.fake !== live) {
      m = { fake: live, offset: x.index - live.results.length, maxIndex: -1 }
      fakeOf.set(x.rec, m)
    }
    m.maxIndex = Math.max(m.maxIndex, x.index)
    live.emitAt(x.index - m.offset, x.text, x.isFinal)
  }

  const apply = (x: Input) => {
    switch (x.type) {
      case "result":
        return deliver(x)
      case "rec-end":
        return h.live()?.abort()
      case "level":
        h.level.db = x.db
        return
      case "pos":
        h.player.duration = x.dur
        h.player.currentTime = x.pos
        return
      case "chunk-end":
        playing = false
        return h.player.onended?.(new Event("ended"))
      case "answer": {
        const i = waiting.shift()
        if (i === undefined) early = x
        else answer(i, x)
        return
      }
      case "tap":
        return h.session[x.action]()
      case "close":
        return h.session.dispose()
    }
  }

  await h.session.start()
  for (const x of inputs) {
    const wait = x.t - Date.now()
    if (wait > 0) await vi.advanceTimersByTimeAsync(wait)
    settleSends()
    apply(x)
    await vi.advanceTimersByTimeAsync(0)
    settleSends()
  }
  await vi.advanceTimersByTimeAsync(TAIL_MS)
  settleSends()
  h.session.dispose()

  const end = Date.now()
  let playbackMs = 0
  phases.forEach((p, i) => {
    if (p.phase === "speaking" || p.phase === "paused") playbackMs += (phases[i + 1]?.t ?? end) - p.t
  })
  const decisions = decisionsOf(h.entries as LogEntry[])
  return {
    decisions,
    log: h.entries as LogEntry[],
    playbackMs,
    phases,
    divergedAt: recording.meta.fidelity === "inputs-only" ? null : firstDivergence(recording.decisions, decisions),
    undelivered,
  }
}

/** Decisions must match in order, kind and text; times may drift by the replay's tick granularity. */
export function firstDivergence(recorded: Decision[], replayed: Decision[], toleranceMs = 500): number | null {
  const n = Math.max(recorded.length, replayed.length)
  for (let i = 0; i < n; i++) {
    const a = recorded[i]
    const b = replayed[i]
    if (!a || !b) return (a ?? b)!.t
    if (a.kind !== b.kind || (a.key ?? "") !== (b.key ?? "") || Math.abs(a.t - b.t) > toleranceMs) return Math.min(a.t, b.t)
  }
  return null
}
