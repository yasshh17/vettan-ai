// Voice mode through its UI. Written against behaviour, not internals, so the same tests ran red on
// the old component (speechSynthesis + /api/research) before the rewrite.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/api", () => ({ refreshHistory: vi.fn(), confirmSessionSaved: vi.fn(async () => true) }))

type Pending = { query: string; resolve: (answer: string) => void; signal?: AbortSignal }
const research: Pending[] = []

const authFetch = vi.fn(async (_url: string, init: RequestInit) => {
  return new Promise((resolve) => {
    research.push({
      query: JSON.parse(String(init.body)).query,
      resolve: (answer) => resolve({ ok: true, status: 200, json: async () => ({ output: answer, citations: [] }) }),
    })
  })
})
const authPost = vi.fn(async () => ({ audio: btoa("mp3"), format: "mp3" }))
vi.mock("@/lib/auth-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth-fetch")>()),
  authFetch: (...a: unknown[]) => authFetch(...(a as [string, RequestInit])),
  authPost: (...a: unknown[]) => authPost(...(a as [])),
}))

vi.mock("@/lib/research-stream", () => ({
  streamResearch: (payload: { query: string }, signal?: AbortSignal) =>
    (async function* () {
      const answer = await new Promise<string>((resolve, reject) => {
        research.push({ query: payload.query, resolve, signal })
        signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))
      })
      yield { type: "token", text: answer }
      yield { type: "done", session_id: "s1", citations: [], metadata: {} }
    })(),
}))

const { confirmSessionSaved, refreshHistory } = await import("@/lib/api")
const { VoiceMode } = await import("@/components/research/voice-mode")

type FakeResult = { 0: { transcript: string; confidence: number }; isFinal: boolean; length: 1 }

class FakeRecognition {
  static all: FakeRecognition[] = []
  continuous = false
  interimResults = false
  lang = ""
  started = false
  results: FakeResult[] = []
  onstart?: (e: unknown) => void
  onresult?: (e: unknown) => void
  onend?: (e: unknown) => void
  onerror?: (e: unknown) => void
  start = vi.fn(() => {
    this.started = true
    this.results = []
    queueMicrotask(() => this.onstart?.({}))
  })
  stop = vi.fn(() => this.end())
  abort = vi.fn(() => this.end())
  constructor() {
    FakeRecognition.all.push(this)
  }
  private end() {
    if (!this.started) return
    this.started = false
    queueMicrotask(() => this.onend?.({}))
  }
  emit(text: string, isFinal: boolean) {
    const last = this.results[this.results.length - 1]
    const index = last && !last.isFinal ? this.results.length - 1 : this.results.length
    this.results[index] = { 0: { transcript: text, confidence: 0.9 }, isFinal, length: 1 }
    this.onresult?.({ resultIndex: index, results: this.results })
  }
}

const live = () => FakeRecognition.all.filter((r) => r.started).at(-1)
const say = (text: string, isFinal = true) => live()?.emit(text, isFinal)
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const queries = () => research.map((r) => r.query.replace(/\s+/g, " ").trim())

const speech = { speak: vi.fn(), cancel: vi.fn() }
let play: ReturnType<typeof vi.fn>
let pause: ReturnType<typeof vi.fn>
const answerStarted = () => speech.speak.mock.calls.length > 0 || play.mock.calls.length > 0
const playbackStopped = () => speech.cancel.mock.calls.length > 0 || pause.mock.calls.length > 0

const ANSWER = "Fusion power joins light atoms to release energy. Reactors such as ITER aim for net gain."

function open() {
  const onClose = vi.fn()
  const view = render(<VoiceMode isOpen onClose={onClose} chatId={null} onAnswered={vi.fn()} />)
  return { close: () => view.rerender(<VoiceMode isOpen={false} onClose={onClose} chatId={null} onAnswered={vi.fn()} />) }
}

async function askAndAnswer() {
  say("what is fusion power")
  await advance(3000)
  expect(queries()).toEqual(["what is fusion power"])
  research[0].resolve(ANSWER)
  await advance(200)
  expect(answerStarted()).toBe(true)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] })
  FakeRecognition.all = []
  research.length = 0
  vi.stubGlobal("webkitSpeechRecognition", FakeRecognition)
  vi.stubGlobal("speechSynthesis", speech)
  vi.stubGlobal(
    "SpeechSynthesisUtterance",
    class {
      onend?: () => void
      constructor(public text: string) {}
    }
  )
  vi.stubGlobal("alert", vi.fn())
  URL.createObjectURL = vi.fn(() => "blob:answer")
  URL.revokeObjectURL = vi.fn()
  play = vi.fn(async () => {})
  pause = vi.fn()
  HTMLMediaElement.prototype.play = play as unknown as HTMLMediaElement["play"]
  HTMLMediaElement.prototype.pause = pause as unknown as HTMLMediaElement["pause"]
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe("voice mode bugs from the live tests", () => {
  it("B1: a short pause inside a question doesn't split it", async () => {
    open()
    await advance(400)
    say("can you research about cancer")
    await advance(600)
    say("treatment")
    await advance(4000)
    expect(queries()).toEqual(["can you research about cancer treatment"])
  })

  it("B9: a stray final result after the send doesn't send a second request", async () => {
    open()
    await advance(400)
    const first = live()!
    say("what is fusion power")
    await advance(3000)
    first.emit("what is fusion power today", true)
    await advance(4000)
    expect(queries()).toEqual(["what is fusion power"])
  })

  it("D1: closing before the turn ends sends nothing", async () => {
    const view = open()
    await advance(400)
    say("what is fusion power")
    await advance(500)
    view.close()
    await advance(5000)
    expect(queries()).toEqual([])
  })

  it("D2: closing while the request is pending aborts it", async () => {
    const view = open()
    await advance(400)
    say("what is fusion power")
    await advance(3000)
    view.close()
    await advance(50)
    expect(research[0].signal?.aborted).toBe(true)
  })

  it("D3: an answer that arrives after close is never spoken", async () => {
    const view = open()
    await advance(400)
    say("what is fusion power")
    await advance(3000)
    view.close()
    research[0].resolve(ANSWER)
    await advance(2000)
    expect(answerStarted()).toBe(false)
    expect(refreshHistory).not.toHaveBeenCalled()
    expect(confirmSessionSaved).not.toHaveBeenCalled()
  })

  it("D7: the mic stays off after close, even when a late answer would have finished", async () => {
    const view = open()
    await advance(400)
    say("what is fusion power")
    await advance(3000)
    view.close()
    const startsAtClose = FakeRecognition.all.reduce((n, r) => n + r.start.mock.calls.length, 0)
    research[0].resolve(ANSWER)
    await advance(500)
    for (const [utterance] of speech.speak.mock.calls) (utterance as { onend?: () => void }).onend?.()
    await advance(2000)
    const startsNow = FakeRecognition.all.reduce((n, r) => n + r.start.mock.calls.length, 0)
    expect(startsNow).toBe(startsAtClose)
    expect(live()).toBeUndefined()
  })

  it("A1: 'Hey, are you there?' while speaking stops playback and sends nothing", async () => {
    open()
    await advance(400)
    await askAndAnswer()
    say("hey are you there")
    await advance(4000)
    expect(playbackStopped()).toBe(true)
    expect(queries()).toEqual(["what is fusion power"])
  })

  it("A2: Stop speaking interrupts playback", async () => {
    open()
    await advance(400)
    await askAndAnswer()
    fireEvent.click(screen.getByRole("button", { name: "Stop speaking" }))
    await advance(50)
    expect(playbackStopped()).toBe(true)
  })

  it("focus moves into voice mode, so Space interrupts instead of pressing the button behind it", async () => {
    const behind = document.createElement("button")
    behind.textContent = "Enter voice mode"
    document.body.appendChild(behind)
    behind.focus()
    open()
    await advance(400)
    expect(screen.getByRole("dialog", { name: "Voice mode" })).toHaveFocus()
    await askAndAnswer()
    fireEvent.keyDown(document.activeElement!, { key: " ", code: "Space" })
    await advance(50)
    expect(playbackStopped()).toBe(true)
    behind.remove()
  })

  it("opening voice mode pauses a report playing on the page", async () => {
    const { PAUSE_REPORT_AUDIO } = await import("@/components/research/audio-player")
    const heard = vi.fn()
    window.addEventListener(PAUSE_REPORT_AUDIO, heard)
    open()
    await advance(10)
    expect(heard).toHaveBeenCalledTimes(1)
    window.removeEventListener(PAUSE_REPORT_AUDIO, heard)
  })

  it("C1: muting while speaking keeps playback going and shows muted", async () => {
    open()
    await advance(400)
    await askAndAnswer()
    const mic = screen.getByRole("button", { name: "Mute microphone" })
    expect(mic).toBeEnabled()
    fireEvent.click(mic)
    await advance(50)
    expect(screen.getByRole("button", { name: "Unmute microphone" })).toBeEnabled()
    expect(playbackStopped()).toBe(false)
    expect(live()).toBeUndefined()
  })

  it("fix 4: a held question asks you to say it again", async () => {
    open()
    await advance(400)
    await askAndAnswer()
    say("the dog barked loudly")
    await advance(4000)
    expect(screen.getByText("Didn't catch that clearly. Say it again, or tap Ask this.")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Ask this" })).toBeEnabled()
    expect(screen.getByRole("button", { name: "Resume" })).toBeEnabled()
  })

  it("U2: a late result after the send is offered on screen as Heard more", async () => {
    open()
    await advance(400)
    const first = live()!
    say("what is fusion power")
    await advance(3000)
    first.emit("today", true)
    await advance(50)
    expect(screen.getByText(/Heard more:/)).toHaveTextContent("what is fusion power today")
    expect(screen.getByRole("button", { name: "Ask instead" })).toBeEnabled()
    expect(queries()).toEqual(["what is fusion power"])
  })
})

describe("voice eval: marks", () => {
  const voiceLog = () => (window as unknown as { __voiceLog?: string[] }).__voiceLog ?? []
  const marks = () => voiceLog().filter((e) => JSON.parse(e).kind === "mark")

  afterEach(() => localStorage.removeItem("voiceDebug"))

  it("M logs a numbered mark in debug mode, but not when typing in a field", async () => {
    localStorage.setItem("voiceDebug", "1")
    vi.spyOn(console, "debug").mockImplementation(() => {})
    open()
    await advance(400)
    fireEvent.keyDown(document.body, { key: "m", code: "KeyM" })
    fireEvent.keyDown(document.body, { key: "M", code: "KeyM" })
    const field = document.createElement("textarea")
    document.body.appendChild(field)
    fireEvent.keyDown(field, { key: "m", code: "KeyM" })
    field.remove()
    expect(marks().map((e) => JSON.parse(e).n)).toEqual([1, 2])
  })

  it("a key event from the document itself, not an element, still marks", async () => {
    localStorage.setItem("voiceDebug", "1")
    vi.spyOn(console, "debug").mockImplementation(() => {})
    open()
    await advance(400)
    fireEvent.keyDown(document, { key: "m", code: "KeyM" })
    fireEvent.keyDown(window, { key: "m", code: "KeyM" })
    expect(marks().map((e) => JSON.parse(e).n)).toEqual([1, 2])
  })

  it("M changes nothing with debug off", async () => {
    open()
    await advance(400)
    fireEvent.keyDown(document.body, { key: "m", code: "KeyM" })
    expect(voiceLog()).toEqual([])
    expect(screen.getByRole("button", { name: "Mute microphone" })).toBeEnabled()
  })
})

describe("the orb follows the voice", () => {
  let frames: FrameRequestCallback[] = []
  let arcs: Array<[number, number]> = []
  const cancel = vi.fn()
  const getContext = HTMLCanvasElement.prototype.getContext
  const paused = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "paused")!

  const frame = (n = 1) => {
    for (let i = 0; i < n; i++) {
      const pending = frames
      frames = []
      arcs = []
      for (const cb of pending) cb(0)
    }
  }
  // Mean distance from the centre of the first 500 particles, which every phase draws.
  const spread = () => arcs.slice(0, 500).reduce((sum, [x, y]) => sum + Math.hypot(x - 200, y - 200), 0) / 500

  beforeEach(() => {
    frames = []
    arcs = []
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb))
    vi.stubGlobal("cancelAnimationFrame", cancel)
    HTMLCanvasElement.prototype.getContext = (() => ({
      fillStyle: "",
      fillRect() {},
      beginPath() {},
      fill() {},
      arc: (x: number, y: number) => arcs.push([x, y]),
    })) as unknown as HTMLCanvasElement["getContext"]
    // jsdom never starts playback; the answer has to look like it's playing.
    Object.defineProperty(HTMLMediaElement.prototype, "paused", { get: () => false, configurable: true })
  })

  afterEach(() => {
    HTMLCanvasElement.prototype.getContext = getContext
    Object.defineProperty(HTMLMediaElement.prototype, "paused", paused)
  })

  it("keeps one animation loop and its particles from open to close, across mic restarts and phases", async () => {
    const { close } = open()
    await advance(400)
    frame(3)
    await askAndAnswer()
    frame(3)
    expect(cancel).not.toHaveBeenCalled()
    close()
    expect(cancel).toHaveBeenCalled()
  })

  it("swells while the answer plays", async () => {
    open()
    await advance(400)
    frame(5)
    const calm = spread()
    await askAndAnswer()
    frame(6)
    expect(spread() / calm).toBeGreaterThan(1.05)
  })

  it("doesn't swell with reduced motion", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
    open()
    await advance(400)
    frame(5)
    const calm = spread()
    await askAndAnswer()
    frame(6)
    expect(spread() / calm).toBeLessThan(1.03)
  })
})
