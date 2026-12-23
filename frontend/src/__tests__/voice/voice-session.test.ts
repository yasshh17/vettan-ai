// Controller rows of the voice-mode test matrix, on fake time with a fake recognizer, meter and player.
import { readFileSync } from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { RateLimitedError } from "@/lib/auth-fetch"
import { toSpeechText } from "@/lib/speech-text"
import { chunkSpeech } from "@/lib/voice/speech-chunks"
import { DEFAULT_GATE, DEFAULT_TIMING } from "@/lib/voice/turn-detector"
import type { StreamEvent } from "@/lib/research-stream"
import type { Tuning } from "@/lib/voice/voice-session"
import { LOUD, QUIET, harness } from "./harness"

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)

const ANSWER =
  "Surgery remains the first option for many solid tumors. Chemotherapy is often given before surgery. Targeted therapies cause fewer side effects."

async function opened(opts: Parameters<typeof harness>[0] = {}) {
  const h = harness(opts)
  await h.session.start()
  // Past the speech gate's 1 s settling.
  await advance(1100)
  return h
}

/** Asks a question and lets the answer start playing. */
async function speaking(h: ReturnType<typeof harness>, answer = ANSWER) {
  if (h.level.db === LOUD) h.level.db = QUIET
  h.say("what is cancer treatment")
  await advance(3000)
  expect(h.queries()).toEqual(["what is cancer treatment"])
  h.answer(0, answer)
  await advance(100)
  expect(h.snap().phase).toBe("speaking")
  expect(h.player.play).toHaveBeenCalled()
}

/** User speech: meter loud while the recognizer reports words, then quiet. */
async function userSays(h: ReturnType<typeof harness>, text: string, ms = 600) {
  h.level.db = LOUD
  await advance(100)
  h.say(text)
  await advance(ms)
  h.level.db = QUIET
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] })
})

afterEach(() => {
  vi.useRealTimers()
})

describe("A: interruption", () => {
  it("echo of the current sentence doesn't pause playback (speakers)", async () => {
    const h = await opened({ meter: true })
    await speaking(h)
    h.player.currentTime = 4
    h.say("surgery remains the first option for many", false)
    await advance(200)
    h.say("surgery remains the first option for many solid tumors", true)
    await advance(3000)
    expect(h.player.pause).not.toHaveBeenCalled()
    expect(h.snap().phase).toBe("speaking")
  })

  it("echo streamed word by word across result boundaries doesn't pause", async () => {
    const h = await opened({ meter: true })
    await speaking(h)
    const sentences = ["Surgery remains the first option for many solid tumors.", "Chemotherapy is often given before surgery."]
    let spokenChars = 0
    for (const sentence of sentences) {
      const words = sentence.split(" ")
      for (let i = 1; i <= words.length; i++) {
        spokenChars += words[i - 1].length + 1
        h.player.currentTime = spokenChars / (ANSWER.length / h.player.duration)
        h.say(words.slice(0, i).join(" "), i === words.length)
        await advance(250)
      }
    }
    expect(h.player.pause).not.toHaveBeenCalled()
    expect(h.snap().phase).toBe("speaking")
  })

  it("A4: a short question said over the answer is held for one tap, then asked once", async () => {
    const h = await opened({ meter: true })
    await speaking(h)
    h.player.currentTime = 4
    await userSays(h, "what about treatment costs", 800)
    await advance(3000)
    expect(h.queries()).toEqual(["what is cancer treatment"])
    expect(h.snap()).toMatchObject({ phase: "paused", ambiguous: "what about treatment costs" })
    h.session.askThis()
    await advance(10)
    expect(h.queries()).toEqual(["what is cancer treatment", "what about treatment costs"])
  })

  it("A6a: a delayed unexplained echo word with a silent meter is held, never asked", async () => {
    const h = await opened({ meter: true })
    await speaking(h)
    h.player.currentTime = 4
    h.say("surgery remains the first option for the dog barked loudly", true)
    await advance(4000)
    expect(h.queries()).toHaveLength(1)
    expect(h.snap().phase).toBe("paused")
    expect(h.snap().ambiguous).toBe("the dog barked loudly")
  })

  it("A6c: echo heard as 'no' at worst stops, and Resume answer undoes it", async () => {
    const h = await opened({ meter: true })
    await speaking(h)
    h.say("no")
    await advance(4000)
    expect(h.queries()).toHaveLength(1)
    expect(h.snap()).toMatchObject({ phase: "listening", canResume: true })
    h.player.currentTime = 5
    h.session.resume()
    await advance(10)
    expect(h.snap().phase).toBe("speaking")
    expect(h.player.currentTime).toBe(4)
  })

  it("A10c: user words without post-pause evidence are held; Ask this sends them once", async () => {
    const h = await opened({ meter: true })
    await speaking(h)
    h.say("what are the side effects of immunotherapy")
    await advance(4000)
    expect(h.snap()).toMatchObject({ phase: "paused", ambiguous: "what are the side effects of immunotherapy" })
    expect(h.queries()).toHaveLength(1)
    h.session.askThis()
    await advance(10)
    expect(h.queries()).toEqual(["what is cancer treatment", "what are the side effects of immunotherapy"])
  })

  it("A10d: ASR-only mode never auto-asks an interruption", async () => {
    const h = await opened()
    await speaking(h)
    h.say("what are the side effects of immunotherapy")
    await advance(4000)
    expect(h.snap().phase).toBe("paused")
    expect(h.queries()).toHaveLength(1)
  })

  it("A11: 'continue' while held resumes from a second earlier", async () => {
    const h = await opened()
    await speaking(h)
    h.player.currentTime = 6
    h.say("the dog barked")
    await advance(4000)
    expect(h.snap().phase).toBe("paused")
    h.say("continue")
    await advance(4000)
    expect(h.snap().phase).toBe("speaking")
    expect(h.player.currentTime).toBe(5)
    expect(h.queries()).toHaveLength(1)
  })

  it("A12: a new question after a held pause is sent once, without the held text", async () => {
    const h = await opened()
    await speaking(h)
    h.say("the dog barked")
    await advance(4000)
    h.say("how much does chemotherapy cost")
    await advance(4000)
    expect(h.queries()).toEqual(["what is cancer treatment", "how much does chemotherapy cost"])
  })

  it("A13: noise with no recognized words doesn't pause", async () => {
    const h = await opened({ meter: true })
    await speaking(h)
    h.level.db = LOUD
    await advance(500)
    h.level.db = QUIET
    await advance(3000)
    expect(h.player.pause).not.toHaveBeenCalled()
  })

  it("A2: interrupt stops at once, aborts prefetch and sends nothing", async () => {
    const h = await opened()
    const long = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} about treatment options.`).join(" ")
    await speaking(h, long)
    const signal = h.fetchSpeech.mock.calls[0][1]
    h.session.interrupt()
    expect(h.player.pause).toHaveBeenCalled()
    expect(h.snap()).toMatchObject({ phase: "listening", canResume: true })
    await advance(10_100)
    expect(signal.aborted).toBe(true)
    expect(h.snap().canResume).toBe(false)
    expect(h.queries()).toHaveLength(1)
  })
})

describe("live speaker test, 2026-12-21", () => {
  const LOG_ANSWER =
    "In 2027, significant advances in cancer treatment came from immunotherapy and targeted drugs. Trials of personalised vaccines expanded across Europe and the United States."

  /** Streams echo words the way Chrome did in the log: one interim update per word, then a final. */
  async function echo(h: ReturnType<typeof harness>, words: string[], final: string, startAt: number) {
    for (let i = 1; i <= words.length; i++) {
      h.player.currentTime = startAt + i * 0.3
      h.say(words.slice(0, i).join(" "), false)
      await advance(100)
    }
    h.say(final, true)
  }

  it("R1: echo of the spoken report intro doesn't pause playback", async () => {
    const h = await opened({ meter: true })
    await speaking(h, LOG_ANSWER)
    await echo(h, ["Here", "is", "your", "vet", "and", "AI", "research"], "Here is your veterin AI researcher", 0.2)
    await advance(4000)
    expect(h.player.pause).not.toHaveBeenCalled()
    expect(h.snap().phase).toBe("speaking")
  })

  it("R2: echo heard after the pause plus a short non-speech sound is never researched", async () => {
    const h = await opened({ meter: true })
    await speaking(h, LOG_ANSWER)
    for (const [i, text] of ["patients", "patients waiting", "patients waiting room", "patients waiting room lights"].entries()) {
      h.say(text, false)
      await advance(i < 3 ? 100 : 200)
    }
    expect(h.snap().phase).toBe("paused")
    await advance(460)
    h.level.db = LOUD
    await advance(440)
    h.level.db = QUIET
    h.say("patients waiting room lights on", true)
    await advance(4000)
    expect(h.queries()).toEqual(["what is cancer treatment"])
    expect(h.snap().phase).toBe("paused")
    expect(h.snap().ambiguous).toBe("patients waiting room lights on")
  })

  it("R3: someone who keeps talking after the pause is asked, once", async () => {
    const h = await opened({ meter: true })
    await speaking(h, LOG_ANSWER)
    h.level.db = LOUD
    const words = ["wait", "what", "about", "treatment", "costs", "in", "europe"]
    for (let i = 1; i <= words.length; i++) {
      h.say(words.slice(0, i).join(" "), i === words.length)
      await advance(400)
      if (i === 2) expect(h.snap().phase).toBe("paused")
    }
    h.level.db = QUIET
    await advance(4000)
    expect(h.queries()).toEqual(["what is cancer treatment", "what about treatment costs in europe"])
  })
})

describe("B: turn timing and late results", () => {
  it("B1: a pause inside a sentence (meter) gives one send with the full text", async () => {
    const h = await opened({ meter: true })
    await userSays(h, "can you research about cancer")
    await advance(1000)
    h.level.db = LOUD
    await advance(100)
    h.say("treatment")
    await advance(300)
    h.level.db = QUIET
    await advance(3000)
    expect(h.queries()).toEqual(["can you research about cancer treatment"])
  })

  it("B6: a slow final is included", async () => {
    const h = await opened({ meter: true })
    await userSays(h, "can you research about cancer", 400)
    h.say("treat", false)
    await advance(1700)
    h.say("treatment", true)
    await advance(3000)
    expect(h.queries()).toEqual(["can you research about cancer treatment"])
  })

  it.each([
    [500, "what is fusion power today"],
    [1990, "what is fusion power today"],
    [2010, "what is fusion power today"],
    [10_000, null],
  ])("B7a/B9/U2: an old-generation final %i ms after the send never joins it; within 3 s it is offered", async (delay, offered) => {
    const h = await opened()
    const first = h.live()!
    h.say("what is fusion power")
    await advance(2800)
    expect(h.queries()).toHaveLength(1)
    await advance(delay)
    first.emit("today", true)
    await advance(4000)
    expect(h.queries()).toEqual(["what is fusion power"])
    expect(h.snap().askInstead).toBe(offered)
    expect(h.log.mock.calls.some(([kind]) => kind === "quarantined")).toBe(true)
  })

  it("B7b/B7c: an old final after new speech doesn't join the new turn", async () => {
    const h = await opened()
    const first = h.live()!
    h.say("can you research about cancer")
    await advance(2800)
    h.answer(0, ANSWER)
    await advance(100)
    h.session.interrupt()
    await advance(10)
    h.say("what about costs", false)
    first.emit("can you research about cancer treatment", true)
    h.say("what about costs", true)
    await advance(4000)
    expect(h.queries()).toEqual(["can you research about cancer", "what about costs"])
  })

  it("B10: speech that starts inside the restart gap asks to repeat instead of sending a clipped turn", async () => {
    const h = await opened({ meter: true })
    await speaking(h)
    h.startDelay.ms = 200
    h.session.interrupt()
    h.level.db = LOUD
    await advance(100)
    h.say("about costs")
    await advance(300)
    h.level.db = QUIET
    await advance(3000)
    expect(h.queries()).toHaveLength(1)
    expect(h.snap().notice).toBe("Didn't catch the start. Say that again?")
  })

  it("B10: echo still sounding when an answer ends doesn't flag the next turn as clipped", async () => {
    const h = await opened({ meter: true })
    await speaking(h)
    h.startDelay.ms = 200
    h.level.db = LOUD
    await advance(500)
    h.player.onended?.(new Event("ended"))
    await advance(100)
    h.level.db = QUIET
    await advance(1000)
    await userSays(h, "what about costs in europe")
    await advance(3000)
    expect(h.queries()).toEqual(["what is cancer treatment", "what about costs in europe"])
  })

  it("B10: speech after onstart but before audio capture begins also counts as clipped", async () => {
    const h = await opened({ meter: true })
    await speaking(h)
    h.startDelay.audioMs = 200
    h.session.interrupt()
    await advance(50)
    h.level.db = LOUD
    await advance(100)
    h.say("about costs")
    await advance(300)
    h.level.db = QUIET
    await advance(3000)
    expect(h.queries()).toHaveLength(1)
    expect(h.snap().notice).toBe("Didn't catch the start. Say that again?")
  })

  it("B11: the mic restarts after the recognizer ends on its own", async () => {
    const h = await opened()
    const first = h.live()!
    await advance(5000)
    first.abort()
    await advance(300)
    expect(h.live()).toBeDefined()
    expect(h.live()).not.toBe(first)
    expect(h.snap().micLive).toBe(true)
  })

  it("B11: words heard before the recognizer ends on its own stay in the turn", async () => {
    const h = await opened()
    await advance(5000)
    h.say("what is fusion")
    await advance(500)
    h.live()!.abort()
    await advance(300)
    h.say("power")
    await advance(3000)
    expect(h.queries()).toEqual(["what is fusion power"])
  })

  it("B11: rapid repeated ends stop with a Retry instead of looping", async () => {
    const h = await opened()
    for (let i = 0; i < 8; i++) {
      h.live()?.abort()
      await advance(1100)
    }
    expect(h.snap().micError).toBe(true)
    const before = h.recs.length
    h.session.retryMic()
    await advance(10)
    expect(h.recs.length).toBe(before + 1)
  })

  it("B12: a new turn during Processing is offered, not sent", async () => {
    const h = await opened()
    h.say("what is fusion power")
    await advance(2800)
    h.say("what is fission power")
    await advance(3000)
    expect(h.queries()).toEqual(["what is fusion power"])
    expect(h.snap().askInstead).toBe("what is fission power")
    const firstSignal = h.research[0].signal
    h.session.askInstead()
    await advance(10)
    expect(firstSignal.aborted).toBe(true)
    expect(h.queries()).toEqual(["what is fusion power", "what is fission power"])
  })

  it("B13: 'cancel' during Processing cancels without a new request", async () => {
    const h = await opened()
    h.say("what is fusion power")
    await advance(2800)
    h.say("cancel")
    await advance(3000)
    expect(h.research[0].signal.aborted).toBe(true)
    expect(h.queries()).toHaveLength(1)
    expect(h.snap().phase).toBe("listening")
  })

  it.each(["hey are you there", "hello", "no", "um", "hey"])(
    "'%s' during Processing leaves the research running",
    async (phrase) => {
      const h = await opened()
      h.say("what is fusion power")
      await advance(2800)
      h.say(phrase)
      await advance(3000)
      expect(h.research[0].signal.aborted).toBe(false)
      expect(h.snap().phase).toBe("processing")
      expect(h.snap().askInstead).toBeFalsy()
    }
  )

  it.each(["stop", "never mind", "forget it"])("'%s' during Processing cancels", async (phrase) => {
    const h = await opened()
    h.say("what is fusion power")
    await advance(2800)
    h.say(phrase)
    await advance(3000)
    expect(h.research[0].signal.aborted).toBe(true)
    expect(h.snap().phase).toBe("listening")
  })

  it("interrupting while play() is still starting keeps Resume, with no audio error", async () => {
    const h = await opened()
    let rejectPlay: (e: unknown) => void = () => {}
    h.player.play.mockImplementation(() => new Promise<void>((_, reject) => (rejectPlay = reject)))
    h.player.pause.mockImplementation(() => rejectPlay(new DOMException("interrupted by pause()", "AbortError")))
    await speaking(h)
    h.session.interrupt()
    await advance(10)
    expect(h.snap()).toMatchObject({ phase: "listening", canResume: true, notice: "I'm listening." })
    h.session.resume()
    await advance(10)
    expect(h.snap().phase).toBe("speaking")
    h.session.interrupt()
    await advance(10)
    expect(h.snap()).toMatchObject({ phase: "listening", canResume: true, notice: "I'm listening." })
  })

  it("a play() that fails while still speaking is reported", async () => {
    const h = await opened()
    h.player.play.mockImplementation(() => Promise.reject(new DOMException("blocked", "NotAllowedError")))
    h.say("what is cancer treatment")
    await advance(3000)
    h.answer(0, ANSWER)
    await advance(100)
    expect(h.snap()).toMatchObject({ phase: "listening", canResume: false, showAnswer: true })
    expect(h.snap().notice).not.toBe("I'm listening.")
  })

  it("echo of a chunk's ending while the next chunk is still loading doesn't pause", async () => {
    const h = await opened({ meter: true })
    const long =
      "Surgery remains the first option for many solid tumors, and surgeons now remove smaller margins with robotic tools that shorten recovery. Chemotherapy is often given before surgery to shrink a tumor so it can be removed whole, which lowers the chance of recurrence later on for most patients. " +
      Array.from({ length: 40 }, (_, i) => `Item ${i} covers immunotherapy dosing schedules in Europe.`).join(" ")
    const chunks = chunkSpeech(toSpeechText(long))
    h.fetchSpeech.mockImplementation((text: string) =>
      text === chunks[0] ? Promise.resolve("blob:0") : new Promise<string>(() => {})
    )
    h.player.duration = 20
    await speaking(h, long)
    h.player.currentTime = 20
    h.player.onended?.(new Event("ended"))
    await advance(20)
    h.say(chunks[0].split(" ").slice(-10).join(" "))
    await advance(50)
    expect(h.snap().phase).toBe("speaking")
    expect(h.entries.filter((e) => e.kind === "candidate")).toEqual([])
  })

  it("'Hey, are you there?' while listening isn't researched", async () => {
    const h = await opened()
    h.say("hey are you there")
    await advance(3000)
    expect(h.queries()).toEqual([])
    expect(h.snap().notice).toBe("I'm listening.")
  })
})

describe("C: mute", () => {
  it("mute and unmute while the mic is still opening leave one meter running, stopped on close", async () => {
    const h = harness({ meter: true })
    h.meterDelay.ms = 500
    const started = h.session.start()
    await advance(100)
    h.session.toggleMute()
    h.session.toggleMute()
    await advance(1000)
    await started
    expect(h.metersStarted()).toBe(2)
    expect(h.meterStop).toHaveBeenCalledTimes(1)
    h.session.dispose()
    expect(h.meterStop).toHaveBeenCalledTimes(2)
  })

  it("C1/C2: mute keeps playback, stops mic and meter; unmute brings both back", async () => {
    const h = await opened({ meter: true })
    await speaking(h)
    h.session.toggleMute()
    await advance(10)
    expect(h.snap()).toMatchObject({ muted: true, micLive: false, meterOn: false, phase: "speaking" })
    expect(h.live()).toBeUndefined()
    expect(h.meterStop).toHaveBeenCalled()
    expect(h.player.pause).not.toHaveBeenCalled()
    h.session.toggleMute()
    await advance(10)
    expect(h.snap()).toMatchObject({ muted: false, micLive: true, meterOn: true })
  })

  it("C3: a denied mic shows a message and doesn't loop", async () => {
    const h = await opened()
    const rec = h.live()!
    rec.onerror?.({ error: "not-allowed" })
    rec.abort()
    await advance(5000)
    expect(h.snap().micDenied).toBe(true)
    expect(h.recs).toHaveLength(1)
  })
})

describe("D: close", () => {
  it("D1: closing while committing sends nothing", async () => {
    const h = await opened()
    h.say("what is fusion power")
    await advance(2650)
    expect(h.snap().phase).toBe("committing")
    h.session.dispose()
    await advance(5000)
    expect(h.queries()).toEqual([])
  })

  it("D4: closing after done but before audio aborts the audio fetch and never plays", async () => {
    const h = await opened()
    let audioSignal: AbortSignal | undefined
    h.fetchSpeech.mockImplementationOnce((_t, signal) => {
      audioSignal = signal
      return new Promise(() => {})
    })
    h.say("what is fusion power")
    await advance(2800)
    h.answer(0, ANSWER)
    await advance(10)
    expect(h.confirmSaved).toHaveBeenCalledTimes(1)
    h.session.dispose()
    await advance(1000)
    expect(audioSignal?.aborted).toBe(true)
    expect(h.player.play).not.toHaveBeenCalled()
  })

  it("D5/D7: closing while speaking stops audio, mic and meter, and nothing restarts", async () => {
    const h = await opened({ meter: true })
    await speaking(h)
    const recsAtClose = h.recs.length
    h.session.dispose()
    await advance(10)
    expect(h.player.pause).toHaveBeenCalled()
    expect(h.meterStop).toHaveBeenCalled()
    expect(h.live()).toBeUndefined()
    h.player.onended?.(new Event("ended"))
    h.recs.at(-1)?.emit("what about costs")
    await advance(5000)
    expect(h.recs.length).toBe(recsAtClose)
    expect(h.queries()).toHaveLength(1)
  })

  it("D6: a quick close and reopen ignores the old session's late answer", async () => {
    const a = await opened()
    a.say("what is fusion power")
    await advance(2800)
    a.session.dispose()
    const b = await opened()
    a.research[0].reply([
      { type: "token", text: ANSWER },
      { type: "done", session_id: "s", citations: [], metadata: {} },
    ])
    await advance(1000)
    expect(a.player.play).not.toHaveBeenCalled()
    expect(b.snap().phase).toBe("listening")
    b.session.dispose()
  })
})

describe("E/F: cancel, errors and stale results", () => {
  it("E1: Cancel aborts and returns to listening", async () => {
    const h = await opened()
    h.say("what is fusion power")
    await advance(2800)
    h.session.cancel()
    await advance(10)
    expect(h.research[0].signal.aborted).toBe(true)
    expect(h.snap()).toMatchObject({ phase: "listening", notice: "Cancelled. Anything already finished stays in history." })
    h.answer(0, ANSWER)
    await advance(100)
    expect(h.player.play).not.toHaveBeenCalled()
  })

  it("E2: after Ask instead, only the new answer plays", async () => {
    const h = await opened()
    h.say("what is fusion power")
    await advance(2800)
    h.say("what is fission power")
    await advance(3000)
    h.session.askInstead()
    await advance(10)
    h.answer(1, "Fission splits heavy atoms.")
    await advance(100)
    expect(h.fetchSpeech.mock.calls.map(([text]) => text)).toEqual(["Fission splits heavy atoms."])
  })

  it("E3: an audio fetch that resolves after an interrupt is not played", async () => {
    const h = await opened()
    let resolveAudio: (url: string) => void = () => {}
    h.fetchSpeech.mockImplementationOnce(() => new Promise((resolve) => (resolveAudio = resolve)))
    h.say("what is fusion power")
    await advance(2800)
    h.answer(0, ANSWER)
    await advance(10)
    h.say("the dog barked")
    await advance(10)
    h.session.interrupt()
    await advance(10_100)
    resolveAudio("blob:late")
    await advance(10)
    expect(h.player.play).not.toHaveBeenCalled()
  })

  it("E4: a network drop shows an error and goes back to listening without a retry", async () => {
    const h = await opened()
    h.say("what is fusion power")
    await advance(2800)
    h.research[0].fail(new TypeError("Failed to fetch"))
    await advance(10)
    expect(h.snap()).toMatchObject({ phase: "listening", notice: "Couldn't research that. Try again." })
    expect(h.queries()).toHaveLength(1)
  })

  it("F7: a research rate limit and a moderation block show their messages", async () => {
    const h = await opened()
    h.say("what is fusion power")
    await advance(2800)
    h.research[0].fail(new RateLimitedError("Too many requests.", 30, "user"))
    await advance(10)
    expect(h.snap().notice).toBe("Daily limit reached. Too many requests.")
    h.say("what is fission power")
    await advance(2800)
    h.research[1].reply([{ type: "blocked", message: "This answer was withheld." }])
    await advance(10)
    expect(h.snap()).toMatchObject({ phase: "listening", notice: "This answer was withheld." })
    expect(h.live()).toBeDefined()
  })

  it("G1: an audio limit mid-answer shows the text and keeps the mic live", async () => {
    const h = await opened()
    h.fetchSpeech.mockRejectedValueOnce(new RateLimitedError("Slow down.", 30, null))
    h.say("what is fusion power")
    await advance(2800)
    h.answer(0, ANSWER)
    await advance(100)
    expect(h.snap()).toMatchObject({ phase: "listening", showAnswer: true, answer: ANSWER })
    expect(h.snap().notice).toBe("Slow down a moment. Slow down.")
    expect(h.snap().micLive).toBe(true)
  })

  it("G2: a long answer plays chunk by chunk with one chunk fetched ahead", async () => {
    const h = await opened()
    const long = Array.from({ length: 95 }, (_, i) => `Finding ${i} explains how the treatment changed outcomes for patients in trial ${i}.`).join(" ")
    await speaking(h, long)
    expect(h.fetchSpeech).toHaveBeenCalledTimes(2)
    expect(h.fetchSpeech.mock.calls[0][0].length).toBeLessThanOrEqual(300)
    h.player.onended?.(new Event("ended"))
    await advance(10)
    expect(h.fetchSpeech).toHaveBeenCalledTimes(3)
    h.session.interrupt()
    await advance(10_100)
    expect(h.fetchSpeech.mock.calls.length).toBeLessThanOrEqual(6)
    expect(h.fetchSpeech).toHaveBeenCalledTimes(3)
  })

  it("each spoken turn sends at most one request across a whole conversation", async () => {
    const h = await opened()
    for (const q of ["what is fusion power", "what is fission power", "what is solar power"]) {
      h.say(q)
      await advance(2800)
      h.answer(h.research.length - 1, "Short answer.")
      await advance(100)
      h.player.onended?.(new Event("ended"))
      await advance(400)
    }
    expect(h.queries()).toEqual(["what is fusion power", "what is fission power", "what is solar power"])
  })
})

describe("rev 5: uncertain sound, late results and restart gaps", () => {
  it("fix 1: a question said over the answer is classified ~1.6 s after your speech, not on the 2.6 s fallback", async () => {
    const h = await opened({ meter: true })
    await speaking(h)
    h.player.currentTime = 4
    h.level.db = LOUD
    for (const text of ["what", "what about", "what about count"]) {
      await advance(300)
      h.say(text, false)
    }
    await advance(300)
    h.level.db = QUIET
    const quietAt = Date.now()
    await advance(220)
    h.say("what about counter comp", false)
    expect(h.snap().phase).toBe("paused")
    await advance(1009)
    h.say("what about count term computing", true)
    await advance(quietAt + 1950 - Date.now())
    expect(h.log.mock.calls.some(([kind]) => kind === "classify")).toBe(true)
  })

  it("U1 test 7: text then 8 s of sound with no results is held, never sent; Ask this sends it once", async () => {
    const h = await opened({ meter: true })
    h.level.db = LOUD
    await advance(100)
    h.say("what are the side effects of", false)
    await advance(8100)
    expect(h.queries()).toEqual([])
    expect(h.snap()).toMatchObject({ uncertain: "what are the side effects of", notice: "I may have missed some of that." })
    h.say("what are the side effects of chemo", false)
    await advance(100)
    expect(h.snap().uncertain).toBe("what are the side effects of chemo")
    h.level.db = QUIET
    await advance(6000)
    expect(h.queries()).toEqual([])
    h.session.askUncertain()
    await advance(10)
    expect(h.queries()).toEqual(["what are the side effects of chemo"])
    expect(h.snap().uncertain).toBeNull()
  })

  it("U1 test 7: Dismiss sends nothing and starts a new generation", async () => {
    const h = await opened({ meter: true })
    h.level.db = LOUD
    await advance(100)
    h.say("what are the side effects of", false)
    await advance(8100)
    const recs = h.recs.length
    h.session.dismissUncertain()
    h.level.db = QUIET
    await advance(6000)
    expect(h.queries()).toEqual([])
    expect(h.snap().uncertain).toBeNull()
    expect(h.recs.length).toBe(recs + 1)
  })

  it("U1 test 8: held the same way when the recognizer stops during the sound", async () => {
    const h = await opened({ meter: true })
    await advance(3000)
    h.level.db = LOUD
    await advance(100)
    h.say("how does immunotherapy", false)
    await advance(1000)
    h.live()!.abort()
    await advance(7200)
    expect(h.queries()).toEqual([])
    expect(h.snap().uncertain).toBe("how does immunotherapy")
  })

  it("U1 test 9: sound with no words holds and sends nothing", async () => {
    const h = await opened({ meter: true })
    h.level.db = LOUD
    await advance(9000)
    h.level.db = QUIET
    await advance(4000)
    expect(h.queries()).toEqual([])
    expect(h.snap().uncertain).toBeNull()
  })

  it("U2 test 3: a result just after the send is offered as Heard more, never merged; Ask instead sends it once", async () => {
    const h = await opened()
    const first = h.live()!
    h.say("can you research about cancer")
    await advance(2800)
    expect(h.queries()).toEqual(["can you research about cancer"])
    await advance(50)
    first.emit("treatment", true)
    await advance(10)
    expect(h.queries()).toEqual(["can you research about cancer"])
    expect(h.snap()).toMatchObject({ askInstead: "can you research about cancer treatment", heardMore: true })
    expect(h.log.mock.calls.some(([kind]) => kind === "late-after-send")).toBe(true)
    h.session.askInstead()
    await advance(10)
    expect(h.queries()).toEqual(["can you research about cancer", "can you research about cancer treatment"])
  })

  it.each([
    [3500, "treatment", false],
    [100, "can you research about cancer", true],
    [100, "something else entirely here", true],
  ])("U2 test 4: a late result %i ms after the send (%s) is logged only", async (delay, text, rewrite) => {
    const h = await opened()
    const first = h.live()!
    h.say("can you research about cancer")
    await advance(2800)
    await advance(delay)
    if (rewrite) first.results = []
    first.emit(text, true)
    await advance(10)
    expect(h.snap().askInstead).toBeNull()
    expect(h.queries()).toHaveLength(1)
  })

  it("U2: after a tapped Ask instead, a later result from the live recognizer is not offered as Heard more", async () => {
    const h = await opened()
    h.say("what is fusion power")
    await advance(2800)
    h.say("what is fission power")
    await advance(3000)
    expect(h.snap().askInstead).toBe("what is fission power")
    const liveAtTap = h.live()!
    h.session.askInstead()
    await advance(50)
    liveAtTap.emit("and its history", true)
    await advance(10)
    expect(h.snap()).toMatchObject({ askInstead: null, heardMore: false })
    expect(h.queries()).toEqual(["what is fusion power", "what is fission power"])
  })

  async function restartGap(h: Awaited<ReturnType<typeof opened>>) {
    await advance(3000)
    h.startDelay.ms = 200
    h.live()!.abort()
  }

  it("U3 test 10: speech lost in the restart gap gets a repeat prompt, not a partial send", async () => {
    const h = await opened({ meter: true })
    await restartGap(h)
    await advance(50)
    h.level.db = LOUD
    await advance(300)
    h.level.db = QUIET
    await advance(400)
    h.say("about costs")
    await advance(4000)
    expect(h.queries()).toEqual([])
    expect(h.snap().notice).toBe("Didn't catch the start. Say that again?")
  })

  it("U3 tests 11-12: a sound only in the gap shows a notice; a question 3 s later is sent in full", async () => {
    const h = await opened({ meter: true })
    await restartGap(h)
    await advance(50)
    h.level.db = LOUD
    await advance(200)
    h.level.db = QUIET
    await advance(2000)
    expect(h.queries()).toEqual([])
    expect(h.snap().notice).toBe("If you said something, please say it again.")
    await advance(800)
    await userSays(h, "what is solar power")
    await advance(4000)
    expect(h.queries()).toEqual(["what is solar power"])
  })

  it("U3 test 13 (stated limit): noise in the gap then a question 0.8 s later is a repeat prompt, never a partial send", async () => {
    const h = await opened({ meter: true })
    await restartGap(h)
    await advance(50)
    h.level.db = LOUD
    await advance(200)
    h.level.db = QUIET
    await advance(800)
    await userSays(h, "what is solar power")
    await advance(4000)
    expect(h.queries()).toEqual([])
    expect(h.snap().notice).toBe("Didn't catch the start. Say that again?")
  })

  it("fix 5: judging a stable interim last word is off by default and pauses sooner when turned on", async () => {
    for (const [tuning, paused] of [[{}, false], [{ interimStableMs: 300 }, true]] as const) {
      const h = await opened({ meter: true, tuning })
      await speaking(h)
      h.say("what about quantum", false)
      await advance(400)
      expect(h.snap().phase === "paused").toBe(paused)
      h.session.dispose()
    }
  })

  it("fix 3: results while speaking log the playback position, and closing ends the log", async () => {
    const h = await opened({ meter: true })
    await speaking(h)
    h.player.currentTime = 2
    h.say("surgery remains", false)
    const entry = h.log.mock.calls.find(([kind, data]) => kind === "result" && data?.base === "speaking")
    expect(entry?.[1]).toMatchObject({ chunk: 0, pos: 2, dur: 10 })
    h.session.dispose()
    expect(h.endLog).toHaveBeenCalledTimes(1)
  })
})

describe("rev 6: the 2026-12-22 browser run (real answer, logged timings)", () => {
  const ANSWER_1222 = readFileSync(path.resolve(__dirname, "fixtures/cancer-answer-2026-12-22.md"), "utf8")
  const [CHUNK0, CHUNK1] = chunkSpeech(toSpeechText(ANSWER_1222))
  const DUR0 = 9.936
  const DUR1 = 183.816

  /** Echo of `text` up to `upTo`, one interim update per word, the way Chrome streamed it. */
  async function echo(h: Awaited<ReturnType<typeof opened>>, prefix: string, text: string, upTo: number, cps: number, lag = 0.3) {
    const re = /\S+/g
    let m: RegExpExecArray | null
    let heard = ""
    while ((m = re.exec(text)) && m.index + m[0].length <= upTo) {
      heard = text.slice(0, m.index + m[0].length)
      h.player.currentTime = (m.index + m[0].length) / cps + lag
      h.say(`${prefix} ${heard}`.trim(), false)
      await advance(60)
    }
    return `${prefix} ${heard}`.trim()
  }

  async function intoChunk1(h: Awaited<ReturnType<typeof opened>>) {
    h.player.duration = DUR0
    await speaking(h, ANSWER_1222)
    const heard0 = await echo(h, "", CHUNK0, CHUNK0.length, CHUNK0.length / DUR0)
    h.player.duration = DUR1
    h.player.currentTime = 0
    h.player.onended?.(new Event("ended"))
    await advance(20)
    return heard0
  }

  it("P1: the chunk-1 opening, spoken faster than the chunk average, doesn't pause playback", async () => {
    const h = await opened({ meter: true })
    const heard0 = await intoChunk1(h)
    const upTo = CHUNK1.indexOf("introduction of") + "introduction of".length
    const heard = await echo(h, heard0, CHUNK1, upTo, 19)
    for (const [t, tail] of [[5.89, "bis"], [5.99, "bisque"], [6.09, "bisc Pacific"], [6.49, "bisc Pacific"], [6.59, "bisc Pacific ant"]] as const) {
      h.player.currentTime = t
      h.say(`${heard} ${tail}`, false)
      await advance(100)
    }
    const candidate = h.log.mock.calls.find(([kind]) => kind === "candidate")
    expect(candidate?.[1]).toBeUndefined()
    expect(h.player.pause).not.toHaveBeenCalled()
    expect(h.snap().phase).toBe("speaking")
  })

  it("P2: 'are you there' over the answer, with the echo tail heard after the pause, stops with no request", async () => {
    const h = await opened({ meter: true })
    const heard0 = await intoChunk1(h)
    const upTo = CHUNK1.indexOf("the expansion") + "the expansion".length
    const heard = await echo(h, heard0, CHUNK1, upTo, 19)
    for (const words of ["are", "are you", "are you there", "are you there therapies"]) {
      h.say(`${heard} ${words}`, false)
      await advance(100)
    }
    expect(h.snap().phase).toBe("paused")
    for (const tail of ["therapies into", "therapies into solid"]) {
      await advance(200)
      h.say(`${heard} are you there ${tail}`, tail.endsWith("solid"))
    }
    await advance(4000)
    const classify = h.log.mock.calls.find(([kind]) => kind === "classify")?.[1]
    expect(classify).toMatchObject({ outcome: "stop" })
    expect(h.snap()).toMatchObject({ phase: "listening", ambiguous: null, notice: "I'm listening." })
    expect(h.queries()).toHaveLength(1)
  })

  it("S6 (2026-12-22 say run): 'hey are you there' after one misheard answer word stops with no 'Heard:' prompt", async () => {
    const h = await opened({ meter: true })
    const heard0 = await intoChunk1(h)
    const upTo = CHUNK1.indexOf("the expansion") + "the expansion".length
    const heard = await echo(h, heard0, CHUNK1, upTo, 19)
    for (const words of ["love", "love hey", "love hey are", "love hey are you", "love hey are you there"]) {
      h.say(`${heard} ${words}`, false)
      await advance(100)
    }
    expect(h.snap().phase).toBe("paused")
    await advance(300)
    h.say(`${heard} love hey are you there`, true)
    await advance(4000)
    expect(h.log.mock.calls.find(([kind]) => kind === "classify")?.[1]).toMatchObject({ outcome: "stop", question: "" })
    expect(h.snap()).toMatchObject({ phase: "listening", ambiguous: null, notice: "I'm listening.", canResume: true })
    expect(h.queries()).toHaveLength(1)
  })

  it("P6 (stated trade-off): saying the answer's next words reads as echo, but 'stop' still interrupts", async () => {
    const h = await opened({ meter: true })
    const heard0 = await intoChunk1(h)
    const upTo = CHUNK1.indexOf("breast cancer") - 1
    const heard = await echo(h, heard0, CHUNK1, upTo, 15.8, 0)
    h.say(`${heard} breast cancer treatment the`, false)
    await advance(200)
    expect(h.snap().phase).toBe("speaking")
    h.say(`${heard} breast cancer treatment the stop`, true)
    await advance(200)
    expect(h.snap().phase).toBe("paused")
  })

  async function throughDrugName(h: Awaited<ReturnType<typeof opened>>) {
    const heard0 = await intoChunk1(h)
    const at = CHUNK1.indexOf("daraxonrasib")
    const heard = await echo(h, heard0, CHUNK1, at - 1, 15.8, 0)
    const pieces = ["derax", "derax and", "deraxanros", "derax and Rossib", "derax and Rossib for", "derax and Rossib for ras"]
    for (const [k, piece] of pieces.entries()) {
      h.player.currentTime = (at + k * 3) / 15.8
      h.say(`${heard} ${piece}`, false)
      await advance(100)
    }
    return heard
  }

  it("S4 (2026-12-22): a drug name Chrome split into pieces doesn't pause playback", async () => {
    const h = await opened({ meter: true })
    await throughDrugName(h)
    expect(h.log.mock.calls.find(([kind]) => kind === "candidate")?.[1]).toBeUndefined()
    expect(h.snap().phase).toBe("speaking")
  })

  it("S5: Stop then Resume over the split drug name plays on instead of pausing again", async () => {
    const h = await opened({ meter: true })
    await throughDrugName(h)
    h.session.interrupt()
    await advance(10)
    h.session.resume()
    await advance(50)
    const at = CHUNK1.indexOf("daraxonrasib")
    for (const [k, piece] of ["approved derax", "approved derax and", "approved derax and Rossib", "approved derax and Rossib for ras"].entries()) {
      h.player.currentTime = (at + k * 3) / 15.8
      h.say(`The FDA ${piece}`, false)
      await advance(100)
    }
    expect(h.log.mock.calls.find(([kind]) => kind === "candidate")?.[1]).toBeUndefined()
    expect(h.snap().phase).toBe("speaking")
  })

  it("G5 (2026-12-22 trial 1): 'are you there' between echo matches pauses, and ends in STOP with no request", async () => {
    const h = await opened({ meter: true })
    const heard0 = await intoChunk1(h)
    const upTo = CHUNK1.indexOf("introduction of") + "introduction of".length
    const heard = await echo(h, heard0, CHUNK1, upTo, 19)
    for (const [t, tail] of [[6.3, "bis"], [6.4, "best"], [6.5, "best specific"], [7.49, "best specific are"], [7.59, "best specific are you"], [7.69, "best specific are you there"], [7.89, "best specific are you there and"], [7.99, "best specific are you there and the"]] as const) {
      h.player.currentTime = t
      h.say(`${heard} ${tail}`, false)
      await advance(100)
      if (h.snap().phase === "paused") break
    }
    expect(h.snap().phase).toBe("paused")
    await advance(300)
    h.say(`${heard} best specific are you there and the expansion of`, true)
    await advance(4000)
    expect(h.log.mock.calls.find(([kind]) => kind === "classify")?.[1]).toMatchObject({ outcome: "stop" })
    expect(h.queries()).toHaveLength(1)
  })

  async function inserted(h: Awaited<ReturnType<typeof opened>>, before: string, pieces: string[]) {
    const heard0 = await intoChunk1(h)
    const at = CHUNK1.indexOf(before) + before.length
    const heard = await echo(h, heard0, CHUNK1, at, 15.8, 0)
    for (const [k, piece] of pieces.entries()) {
      h.player.currentTime = (at + k * 3) / 15.8
      h.say(`${heard} ${piece}`, false)
      await advance(100)
    }
  }

  it("V1 (rev 8, 77 s): 'which can kind of be activated' doesn't pause playback", async () => {
    const h = await opened({ meter: true })
    await inserted(h, "which can", ["kind", "kind of", "kind of be", "kind of be activ"])
    expect(h.log.mock.calls.find(([kind]) => kind === "candidate")?.[1]).toBeUndefined()
    expect(h.snap().phase).toBe("speaking")
  })

  it("V2 (rev 8, 88 s): 'directson racism for ras' doesn't pause playback", async () => {
    const h = await opened({ meter: true })
    await inserted(h, "The FDA approved", [
      "direct", "directs", "directson", "directson rac", "directson racism", "directson racism for", "directson racism for ras",
    ])
    expect(h.log.mock.calls.find(([kind]) => kind === "candidate")?.[1]).toBeUndefined()
    expect(h.snap().phase).toBe("speaking")
  })

  it("V3 (rev 8 guard): a question said over the answer before its next words still pauses", async () => {
    const h = await opened({ meter: true })
    await inserted(h, "which can", ["what", "what about", "what about quantum", "what about quantum computing", "what about quantum computing be"])
    expect(h.snap().phase).toBe("paused")
  })
})

describe("rev 8: dropped words and quiet room sounds", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  async function saysStream(h: ReturnType<typeof harness>, interims: string[], final: string, db = LOUD) {
    h.level.db = db
    await advance(100)
    for (const text of interims) {
      h.say(text, false)
      await advance(200)
    }
    h.say(final, true)
    await advance(300)
    h.level.db = QUIET
  }

  it("V4 (2026-12-22): a final that drops the words its live text showed is held; Ask this sends it once", async () => {
    const h = await opened({ meter: true })
    await saysStream(h, ["Okay", "Okay in", "20", "202", "2026"], "2026")
    await advance(4000)
    expect(h.queries()).toEqual([])
    expect(h.snap()).toMatchObject({ uncertain: "2026", notice: "I may have missed some of that." })
    h.session.askUncertain()
    await advance(10)
    expect(h.queries()).toEqual(["2026"])
  })

  it("V4: Dismiss sends nothing", async () => {
    const h = await opened({ meter: true })
    await saysStream(h, ["Okay", "Okay in", "2026"], "2026")
    await advance(4000)
    h.session.dismissUncertain()
    await advance(4000)
    expect(h.queries()).toEqual([])
  })

  it.each([
    [["Cancer", "Cancer de", "Cancer developments", "Cancer developments in"], "Cancer developments in 2027"],
    [["research for", "research for kids"], "research four kids"],
    [["what are the side", "what are the side effects of"], "what are side effects"],
  ])("V5: normal revisions still send: %j -> %s", async (interims, final) => {
    const h = await opened({ meter: true })
    await saysStream(h, interims, final)
    await advance(4000)
    expect(h.queries()).toEqual([final])
  })

  it("V5: after a held pause, a repeated question whose final drops words is held, not sent", async () => {
    const h = await opened({ meter: true })
    await speaking(h)
    h.player.currentTime = 4
    await userSays(h, "what about treatment costs", 800)
    await advance(3000)
    expect(h.snap()).toMatchObject({ phase: "paused", ambiguous: "what about treatment costs" })
    await saysStream(h, ["Okay", "Okay in", "2026"], "2026")
    await advance(4000)
    expect(h.queries()).toEqual(["what is cancer treatment"])
    expect(h.snap()).toMatchObject({ uncertain: "2026", ambiguous: "" })
  })

  it("V6 (2026-12-22): quiet wordless sounds after a final don't hold the question", async () => {
    const h = await opened({ meter: true })
    await saysStream(h, ["can you research", "can you research about cancer"], "can you research about cancer treatment", -12)
    const finalAt = Date.now()
    let sentAt: number | null = null
    for (let k = 0; k < 14; k++) {
      await advance(500)
      h.level.db = -45
      await advance(200)
      h.level.db = QUIET
      if (sentAt === null && h.queries().length) sentAt = Date.now()
    }
    expect(h.queries()).toEqual(["can you research about cancer treatment"])
    expect(h.snap().uncertain).toBeNull()
    expect(sentAt! - finalAt).toBeLessThanOrEqual(1500 + 150 + 700)
  })

  async function restartGap(h: Awaited<ReturnType<typeof opened>>) {
    await advance(3000)
    h.startDelay.ms = 200
    h.live()!.abort()
  }

  it("V7 (2026-12-22): a quiet sound in the restart gap doesn't clip a louder question", async () => {
    const h = await opened({ meter: true })
    await restartGap(h)
    await advance(50)
    h.level.db = -45
    await advance(200)
    h.level.db = QUIET
    await advance(800)
    await saysStream(h, ["cancer developments"], "cancer developments in 2027", -12)
    await advance(4000)
    expect(h.queries()).toEqual(["cancer developments in 2027"])
  })

  it("V7 (guard): a sound near speech level in the gap still asks to repeat", async () => {
    const h = await opened({ meter: true })
    await restartGap(h)
    await advance(50)
    h.level.db = -14
    await advance(200)
    h.level.db = QUIET
    await advance(800)
    await saysStream(h, ["cancer developments"], "cancer developments in 2027", -12)
    await advance(4000)
    expect(h.queries()).toEqual([])
    expect(h.snap().notice).toBe("Didn't catch the start. Say that again?")
  })
})

describe("a limit message stays on screen", () => {
  async function gapSound(h: Awaited<ReturnType<typeof opened>>) {
    await advance(3000)
    h.startDelay.ms = 200
    h.live()!.abort()
    await advance(50)
    h.level.db = LOUD
    await advance(200)
    h.level.db = QUIET
    await advance(2000)
  }

  it("L1 (2026-12-22): a sound in the restart gap doesn't replace the daily-limit message", async () => {
    const h = await opened({ meter: true })
    await userSays(h, "what is fusion power")
    await advance(2800)
    h.research[0].fail(new RateLimitedError("It resets in 15h.", 30, "user"))
    await advance(10)
    expect(h.snap().notice).toBe("Daily limit reached. It resets in 15h.")
    await gapSound(h)
    expect(h.snap().notice).toBe("Daily limit reached. It resets in 15h.")
  })

  it("L2: an audio limit mid-answer survives a gap sound too", async () => {
    const h = await opened({ meter: true })
    h.fetchSpeech.mockRejectedValueOnce(new RateLimitedError("It resets in 15h.", 30, "user"))
    await userSays(h, "what is fusion power")
    await advance(2800)
    h.answer(0, ANSWER)
    await advance(100)
    const notice = h.snap().notice
    expect(notice).toContain("It resets in 15h.")
    await gapSound(h)
    expect(h.snap().notice).toBe(notice)
  })

  it("L3 (guard): with only \"I'm listening.\" showing, a gap sound still asks to repeat", async () => {
    const h = await opened({ meter: true })
    await userSays(h, "stop")
    await advance(2800)
    expect(h.snap().notice).toBe("I'm listening.")
    await gapSound(h)
    expect(h.snap().notice).toBe("If you said something, please say it again.")
  })
})

describe("voice eval: what the debug log records", () => {
  const entries = (h: ReturnType<typeof harness>, kind: string) =>
    h.log.mock.calls.filter(([k]) => k === kind).map(([, data]) => data)

  it("logs the build version on open, the answer's chunks, each chunk's start and end", async () => {
    const h = await opened()
    expect(entries(h, "open")[0]).toMatchObject({ version: "dev" })
    await speaking(h)
    expect(entries(h, "speak")).toEqual([{ chunks: chunkSpeech(toSpeechText(ANSWER)) }])
    expect(entries(h, "play")).toEqual([{ chunk: 0 }])
    h.player.onended!(new Event("ended"))
    await advance(10)
    expect(entries(h, "chunk-end")).toEqual([{ chunk: 0 }])
  })

  it("mark() logs a counter", async () => {
    const h = await opened()
    h.session.mark()
    h.session.mark()
    expect(entries(h, "mark")).toEqual([{ n: 1 }, { n: 2 }])
  })
})

describe("voice eval: taps are logged so a replay can repeat them", () => {
  it("every on-screen action logs a tap with its name", async () => {
    const h = await opened()
    const actions = [
      "retryMic", "toggleMute", "askUncertain", "dismissUncertain", "cancel",
      "askInstead", "dismissAskInstead", "interrupt", "resume", "askThis",
    ] as const
    for (const a of actions) h.session[a]()
    const taps = h.log.mock.calls.filter(([k]) => k === "tap").map(([, d]) => d?.action)
    expect(taps).toEqual([...actions])
  })
})

describe("follow-ups: voice questions continue the chat", () => {
  async function ask(h: Awaited<ReturnType<typeof opened>>, text: string) {
    h.say(text)
    await advance(2800)
  }

  it("F1: in an open chat, every question is a follow-up there", async () => {
    const onAnswered = vi.fn()
    const h = await opened({ chatId: "c1", onAnswered })
    await ask(h, "is fusion safer than fission")
    expect(h.research[0].payload).toMatchObject({ session_id: "c1", is_followup: true, source: "voice" })
    h.answer(0, ANSWER, "c1")
    await advance(100)
    expect(onAnswered).toHaveBeenCalledWith("c1", "is fusion safer than fission")
    h.session.interrupt()
    await advance(10)
    await ask(h, "what about cost")
    expect(h.research[1].payload).toMatchObject({ session_id: "c1", is_followup: true })
  })

  it("a new chat that wasn't saved still plays, isn't opened, and the next question starts a new one", async () => {
    const onAnswered = vi.fn()
    const h = await opened({ onAnswered })
    h.confirmSaved.mockResolvedValue(false)
    await ask(h, "what is solar power")
    h.answer(0, ANSWER, "lost1")
    await advance(100)
    expect(h.snap().phase).toBe("speaking")
    expect(h.confirmSaved).toHaveBeenCalledWith("lost1")
    expect(onAnswered).not.toHaveBeenCalled()
    h.session.interrupt()
    await advance(10)
    await ask(h, "how efficient is it")
    expect(h.research[1].payload.session_id).toBeUndefined()
  })

  it("F2: from an empty page, the first question starts a chat and the next one continues it", async () => {
    const onAnswered = vi.fn()
    const h = await opened({ onAnswered })
    await ask(h, "what is solar power")
    expect(h.research[0].payload.session_id).toBeUndefined()
    expect(h.research[0].payload.is_followup).toBeUndefined()
    h.answer(0, ANSWER, "new1")
    await advance(100)
    h.session.interrupt()
    await advance(10)
    await ask(h, "how efficient is it")
    expect(h.research[1].payload).toMatchObject({ session_id: "new1", is_followup: true })
    h.answer(1, ANSWER, "new1")
    await advance(100)
    expect(onAnswered.mock.calls).toEqual([
      ["new1", "what is solar power"],
      ["new1", "how efficient is it"],
    ])
  })

  it("F3: a cancelled, blocked, failed or closed turn never reports an answer", async () => {
    const onAnswered = vi.fn()
    const h = await opened({ chatId: "c1", onAnswered })
    await ask(h, "what is fusion power")
    h.session.cancel()
    await advance(10)
    h.answer(0, ANSWER, "c1")
    await advance(100)
    await ask(h, "what is fission power")
    h.research[1].reply([{ type: "blocked", message: "This answer was withheld." }])
    await advance(10)
    await ask(h, "what is wind power")
    h.research[2].fail(new TypeError("Failed to fetch"))
    await advance(10)
    await ask(h, "what is solar power")
    h.session.dispose()
    h.answer(3, ANSWER, "c1")
    await advance(100)
    expect(h.queries()).toHaveLength(4)
    expect(onAnswered).not.toHaveBeenCalled()
  })
})


describe("mic start-up", () => {
  it("M6 (2026-12-22): with a silent first frame in a -50 dB room, a question is sent on time, not held", async () => {
    const h = harness({ meter: true })
    h.level.db = -180
    await h.session.start()
    await advance(20)
    h.level.db = -50
    await advance(1000)
    await userSays(h, "what is wind power")
    h.level.db = -50
    await advance(DEFAULT_TIMING.tEnd + DEFAULT_TIMING.grace + 200)
    expect(h.queries()).toEqual(["what is wind power"])
    expect(h.log.mock.calls.find(([kind]) => kind === "uncertain")).toBeUndefined()
  })

  async function levels(h: ReturnType<typeof harness>, steps: [number, number][]) {
    for (const [db, ms] of steps) {
      h.level.db = db
      await advance(ms)
    }
  }

  it("M12 (run 1): after the mic's start-up overshoot, a question at 2 s is sent on time, not held", async () => {
    const h = harness({ meter: true })
    h.level.db = -180
    await h.session.start()
    await advance(20)
    await levels(h, [[-90, 200], [-36, 200], [-40, 200], [-44, 200], [-48, 200], [-50, 980]])
    await userSays(h, "what is wind power")
    h.level.db = -50
    await advance(DEFAULT_TIMING.tEnd + DEFAULT_TIMING.grace + 200)
    expect(h.queries()).toEqual(["what is wind power"])
    expect(h.log.mock.calls.find(([kind]) => kind === "uncertain")).toBeUndefined()
  })

  it("M13: a question while the gate is still settling is sent on the recognizer's timing", async () => {
    const h = harness({ meter: true })
    h.level.db = -180
    await h.session.start()
    await advance(20)
    await levels(h, [[-50, 480]])
    await userSays(h, "what is solar power")
    h.level.db = -50
    await advance(DEFAULT_TIMING.tAsr + 300)
    expect(h.queries()).toEqual(["what is solar power"])
    expect(h.log.mock.calls.find(([kind]) => kind === "uncertain")).toBeUndefined()
  })
})

describe("cut-off (2026-12-22)", () => {
  /** Chrome's words stop while the voice runs on for 2.3 s, as in the live log. */
  async function wordsStopEarly(h: ReturnType<typeof harness>) {
    h.level.db = LOUD
    await advance(100)
    h.say("how does it", false)
    await advance(300)
    h.say("how does it prepare", true)
    await advance(2300)
    h.level.db = QUIET
  }

  it("C7: isn't sent cut off; it is held, late words update it, and Ask this sends it once", async () => {
    const h = await opened({ meter: true })
    await wordsStopEarly(h)
    await advance(DEFAULT_TIMING.tEnd + DEFAULT_TIMING.grace + 100)
    expect(h.queries()).toEqual([])
    await advance(DEFAULT_TIMING.windowMaxMs)
    expect(h.snap()).toMatchObject({ uncertain: "how does it prepare", notice: "I may have missed some of that." })
    expect(h.log.mock.calls.find(([kind]) => kind === "uncertain")?.[1]).toMatchObject({ tail: true })
    h.say("to fission", true)
    await advance(10)
    expect(h.snap().uncertain).toBe("how does it prepare to fission")
    h.session.askUncertain()
    await advance(10)
    expect(h.queries()).toEqual(["how does it prepare to fission"])
  })

  it("C8: late words inside the wait send the whole question once", async () => {
    const h = await opened({ meter: true })
    await wordsStopEarly(h)
    await advance(1200)
    h.say("to fission", true)
    await advance(DEFAULT_TIMING.tEnd + DEFAULT_TIMING.grace + 200)
    expect(h.queries()).toEqual(["how does it prepare to fission"])
    expect(h.log.mock.calls.find(([kind]) => kind === "uncertain")).toBeUndefined()
  })
})

describe("short sounds (2026-12-22 trial 3)", () => {
  it("K4: sounds every 500 ms after a question don't keep it from being sent", async () => {
    const h = await opened({ meter: true })
    await userSays(h, "what is solar power")
    const speechEnd = Date.now()
    let sentAfter: number | null = null
    const step = async (ms: number) => {
      for (let t = 0; t < ms; t += 20) {
        await advance(20)
        if (sentAfter === null && h.queries().length) sentAfter = Date.now() - speechEnd
      }
    }
    await step(400)
    for (let i = 0; i < 16; i++) {
      h.level.db = -35
      await step(180)
      h.level.db = QUIET
      await step(320)
    }
    expect(h.queries()).toEqual(["what is solar power"])
    // The last sound starting inside the pause still gets its full wait; later ones don't add to it.
    const { tEnd, windowMinMs, grace } = DEFAULT_TIMING
    const { hangoverMs } = DEFAULT_GATE
    expect(sentAfter).toBeLessThanOrEqual(hangoverMs + tEnd + 180 + hangoverMs + windowMinMs + grace + 40)
    expect(h.log.mock.calls.find(([kind]) => kind === "uncertain")).toBeUndefined()
  })
})

describe("orb level", () => {
  it("follows the mic while listening and drops to 0 when muted", async () => {
    const h = await opened({ meter: true })
    expect(h.session.level()).toBe(0)
    h.level.db = LOUD
    await advance(40)
    expect(h.session.level()).toBe(1)
    h.session.toggleMute()
    expect(h.session.level()).toBe(0)
  })

  it("is 0 while researching, even with sound in the room", async () => {
    const h = await opened({ meter: true })
    h.say("what is cancer treatment")
    await advance(3000)
    expect(h.snap().phase).toBe("processing")
    h.level.db = LOUD
    await advance(40)
    expect(h.session.level()).toBe(0)
  })

  it("follows the answer audio while speaking, not the mic hearing it", async () => {
    const h = await opened({ meter: true })
    await speaking(h)
    h.level.db = LOUD
    await advance(40)
    h.playback.level = 0.3
    expect(h.session.level()).toBe(0.3)
    // No curve yet for this chunk: a steady mid level, never a frozen orb.
    h.playback.level = null
    expect(h.session.level()).toBe(0.5)
  })
})
