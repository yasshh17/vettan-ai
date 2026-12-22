// A scripted session, recorded through the real debug log: the eval's built-in interruption case.
import { vi } from "vitest"
import { toSpeechText } from "@/lib/speech-text"
import { chunkSpeech } from "@/lib/voice/speech-chunks"
import { LOUD, QUIET, harness } from "../harness"
import { fromLog, type LogEntry, type Recording } from "./recording"

const ANSWER =
  "Surgery remains the first option for many solid tumors. Chemotherapy is often given before surgery. Targeted therapies cause fewer side effects."

/** A scripted session: a question, an answer with echo, an interruption, then a spoken question. */
export async function scriptedRecording(): Promise<Recording> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"], now: 0 })
  const h = harness({ meter: true })
  h.startDelay.audioMs = 210
  const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  const speak = async (words: string[], ms = 250) => {
    for (let i = 0; i < words.length; i++) {
      h.live()?.emit(words.slice(0, i + 1).join(" "), i === words.length - 1)
      await advance(ms)
    }
  }
  await h.session.start()
  await advance(1000)
  h.session.mark()
  h.level.db = LOUD
  await advance(100)
  await speak("what is cancer treatment".split(" "))
  h.level.db = QUIET
  await advance(3000)
  h.answer(0, ANSWER)
  await advance(300)
  const echo = chunkSpeech(toSpeechText(ANSWER))[0].split(" ")
  for (let i = 0; i < 8; i++) {
    h.player.currentTime = i * 0.4
    h.live()?.emit(echo.slice(0, i + 1).join(" "), false)
    await advance(400)
  }
  h.session.mark()
  h.level.db = LOUD
  await advance(100)
  for (const w of ["hey", "hey are", "hey are you", "hey are you there"]) {
    h.player.currentTime += 0.3
    h.live()?.emit(`${echo.slice(0, 8).join(" ")} ${w}`, false)
    await advance(300)
  }
  h.level.db = QUIET
  await advance(4000)
  h.session.mark()
  h.level.db = LOUD
  await advance(100)
  await speak("how does immunotherapy work".split(" "))
  h.level.db = QUIET
  await advance(4000)
  h.session.dispose()
  const entries = h.entries as LogEntry[]
  vi.useRealTimers()
  return fromLog(entries, {
    name: "scripted",
    condition: "say",
    script: ["what is cancer treatment", "hey are you there", "how does immunotherapy work"],
  })
}
