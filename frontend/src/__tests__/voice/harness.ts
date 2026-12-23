// Fake recognizer, meter and player around a real VoiceSession, shared by the tests and the voice eval.
import { vi } from "vitest"
import type { ResearchPayload, StreamEvent } from "@/lib/research-stream"
import { VoiceSession, type RecognitionLike, type Tuning, type VoiceDeps } from "@/lib/voice/voice-session"

export const QUIET = -70
export const LOUD = -20

export class FakeRec implements RecognitionLike {
  continuous = false
  interimResults = false
  lang = ""
  started = false
  results: Array<{ 0: { transcript: string }; isFinal: boolean }> = []
  onstart: ((e: unknown) => void) | null = null
  onaudiostart: ((e: unknown) => void) | null = null
  onresult: RecognitionLike["onresult"] = null
  onend: ((e: unknown) => void) | null = null
  onerror: RecognitionLike["onerror"] = null
  constructor(private startDelay: { ms: number; audioMs: number }) {}
  start = vi.fn(() => {
    this.started = true
    const begin = () => {
      if (!this.started) return
      this.onstart?.({})
      if (this.startDelay.audioMs) setTimeout(() => this.started && this.onaudiostart?.({}), this.startDelay.audioMs)
      else this.onaudiostart?.({})
    }
    if (this.startDelay.ms) setTimeout(begin, this.startDelay.ms)
    else queueMicrotask(begin)
  })
  abort = vi.fn(() => {
    if (!this.started) return
    this.started = false
    queueMicrotask(() => this.onend?.({}))
  })
  /** A result at a recorded index; earlier slots the recording never showed read as empty finals. */
  emitAt(index: number, text: string, isFinal: boolean) {
    for (let i = this.results.length; i < index; i++) this.results[i] = { 0: { transcript: "" }, isFinal: true }
    this.results[index] = { 0: { transcript: text }, isFinal }
    this.results.length = index + 1
    this.onresult?.({ resultIndex: index, results: this.results })
  }
  emit(text: string, isFinal = true) {
    const last = this.results.at(-1)
    const index = last && !last.isFinal ? this.results.length - 1 : this.results.length
    this.results[index] = { 0: { transcript: text }, isFinal }
    this.onresult?.({ resultIndex: index, results: this.results })
  }
}

export type Pending = { query: string; payload: ResearchPayload; signal: AbortSignal; reply: (events: StreamEvent[]) => void; fail: (e: unknown) => void }

export function harness(
  opts: { meter?: boolean; tuning?: Partial<Tuning>; chatId?: string | null; onAnswered?: VoiceDeps["onAnswered"] } = {}
) {
  const recs: FakeRec[] = []
  const research: Pending[] = []
  const level = { db: QUIET }
  const startDelay = { ms: 0, audioMs: 0 }
  const meterStop = vi.fn()
  const meterDelay = { ms: 0 }
  let metersStarted = 0
  let urlCount = 0
  const player = {
    src: "",
    currentTime: 0,
    duration: 10,
    onended: null as ((e: Event) => void) | null,
    play: vi.fn(async () => {}),
    pause: vi.fn(),
  }
  const playback = { level: null as number | null }
  const fetchSpeech = vi.fn(async (_text: string, _signal: AbortSignal) => `blob:${++urlCount}`)
  const refreshHistory = vi.fn()
  const confirmSaved = vi.fn(async (_id: string) => true)
  const entries: Array<{ t: number; kind: string; [key: string]: unknown }> = []
  const log = vi.fn((kind: string, data?: Record<string, unknown>) => {
    entries.push({ t: Date.now(), kind, ...data })
  })
  const endLog = vi.fn()
  const deps: VoiceDeps = {
    createRecognition: () => {
      const rec = new FakeRec(startDelay)
      recs.push(rec)
      return rec
    },
    startMeter: async (onFrame) => {
      if (!opts.meter) return null
      if (meterDelay.ms) await new Promise((r) => setTimeout(r, meterDelay.ms))
      metersStarted++
      const timer = setInterval(() => onFrame(Date.now(), level.db), 20)
      return {
        stop: () => {
          clearInterval(timer)
          meterStop()
        },
      }
    },
    player,
    streamResearch: (payload, signal) =>
      (async function* () {
        const events = await new Promise<StreamEvent[]>((resolve, reject) => {
          research.push({ query: payload.query, payload, signal, reply: resolve, fail: reject })
          signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))
        })
        for (const event of events) yield event
      })(),
    fetchSpeech,
    playbackLevel: () => playback.level,
    revokeUrl: vi.fn(),
    refreshHistory,
    confirmSaved,
    now: () => Date.now(),
    lang: "en-US",
    log,
    endLog,
    tuning: opts.tuning,
    chatId: opts.chatId,
    onAnswered: opts.onAnswered,
  }
  const session = new VoiceSession(deps)
  const live = () => recs.filter((r) => r.started).at(-1)
  return {
    session,
    recs,
    research,
    level,
    startDelay,
    meterStop,
    meterDelay,
    metersStarted: () => metersStarted,
    player,
    playback,
    fetchSpeech,
    refreshHistory,
    confirmSaved,
    log,
    entries,
    endLog,
    live,
    say: (text: string, isFinal = true) => live()?.emit(text, isFinal),
    snap: () => session.getSnapshot(),
    queries: () => research.map((r) => r.query),
    answer: (i: number, text: string, sessionId = "s") =>
      research[i].reply([
        { type: "token", text },
        { type: "done", session_id: sessionId, citations: [], metadata: {} },
      ]),
  }
}
