import { describe, expect, it } from "vitest"
import { toSpeechText } from "@/lib/speech-text"
import { chunkSpeech, splitSentences } from "@/lib/voice/speech-chunks"

const sentence = (i: number) => `Finding ${i} explains how the treatment changed outcomes for patients in trial number ${i}.`

describe("speech chunks", () => {
  it("G2: an ~8k answer is at most six audio calls and starts with a short chunk", () => {
    const text = Array.from({ length: 95 }, (_, i) => sentence(i)).join(" ")
    expect(text.length).toBeGreaterThan(7800)
    const chunks = chunkSpeech(text)
    expect(chunks.length).toBeLessThanOrEqual(6)
    expect(chunks[0].length).toBeLessThanOrEqual(300)
    for (const chunk of chunks.slice(1)) expect(chunk.length).toBeLessThanOrEqual(3000)
    expect(chunks.join(" ")).toBe(text)
  })

  it("splits a sentence longer than the limit at a word boundary", () => {
    const long = `${"word ".repeat(100).trim()}.`
    const chunks = chunkSpeech(long, 100, 200)
    expect(chunks[0].length).toBeLessThanOrEqual(100)
    expect(chunks.every((c) => c.length <= 200)).toBe(true)
    expect(chunks.join(" ")).toBe(long)
  })

  it("splits on sentence ends and line breaks, ending a bare line so it isn't run into the next", () => {
    expect(splitSentences("One. Two!\nThree\nFour?")).toEqual(["One.", "Two!", "Three.", "Four?"])
    expect(splitSentences("Key points:\nCosts")).toEqual(["Key points:", "Costs."])
  })

  it("keeps decimals, prices and abbreviations whole", () => {
    const text = "Chemo costs about $10.5k. Rates rose 3.5 percent in the U.S. last year (see v2.1)."
    expect(chunkSpeech(text).join(" ")).toBe(text)
  })

  it("reads a prepared answer's heading and list lines as separate sentences", () => {
    const speech = toSpeechText("## Costs\n\n- Rates rose 3.5 percent\n- The U.S. market hit $1.2 billion")
    expect(chunkSpeech(speech)).toEqual(["Costs. Rates rose 3.5 percent. The U.S. market hit $1.2 billion."])
  })

  it("G3: speech text is stable when the backend prepares it again", () => {
    const markdown = "## Costs\n\n- **Chemo**: about $10k\n\n| Drug | Price |\n|---|---|\n| A | 5 |\n\nSee [the study](https://x.y)."
    const once = toSpeechText(markdown)
    expect(toSpeechText(once)).toBe(once)
  })
})
