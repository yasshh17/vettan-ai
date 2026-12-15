import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

import { toSpeechText } from "@/lib/speech-text"

const shared = JSON.parse(
  readFileSync(path.resolve(__dirname, "../../../backend/tests/fixtures/speech_cases.json"), "utf8")
) as { name: string; input: string; spoken: string }[]

describe("toSpeechText: cases shared with backend/audio/tts.py", () => {
  it.each(shared.map((c) => [c.name, c.input, c.spoken]))("%s", (_name, input, spoken) => {
    expect(toSpeechText(input)).toBe(spoken)
  })
})

describe("toSpeechText", () => {
  it("drops heading markers but keeps the heading", () => {
    expect(toSpeechText("## How they differ")).toBe("How they differ")
  })

  it("reads a table row as a sentence", () => {
    const answer = "| Property | TCP |\n|---|---|\n| Connection | Handshake first |"

    const spoken = toSpeechText(answer)

    expect(spoken).not.toContain("|")
    expect(spoken).not.toContain("---")
    expect(spoken).toContain("Property: Connection. TCP: Handshake first.")
  })

  it("names the column each table value belongs to", () => {
    const answer = "| Property | TCP | UDP |\n|---|---|---|\n| Connection | Handshake first | None |"

    expect(toSpeechText(answer)).toBe("Property: Connection. TCP: Handshake first. UDP: None.")
  })

  it("says an empty cell instead of shifting the columns", () => {
    const answer = "| Property | TCP | UDP |\n|---|---|---|\n| Ordering | | Not guaranteed |"

    expect(toSpeechText(answer)).toBe("Property: Ordering. TCP: none. UDP: Not guaranteed.")
  })

  it("strips a delimiter row that ends the text", () => {
    const spoken = toSpeechText("| A | B |\n|---|---|")

    expect(spoken).not.toContain("---")
    expect(spoken).not.toContain("|")
  })

  it("skips a table row that held only a citation", () => {
    const answer = "| Property | TCP |\n|---|---|\n| [Source: cdc.gov] | |\n| Speed | Slower |"

    expect(toSpeechText(answer)).toBe("Property: Speed. TCP: Slower.")
  })

  it("speaks a data row of single dashes instead of mistaking it for the delimiter", () => {
    const spoken = toSpeechText("| A | B |\n|---|---|\n| - | - |\n| x | y |")

    expect(spoken).toContain("A: none. B: none.")
    expect(spoken).toContain("A: x. B: y.")
  })

  it("keeps an escaped pipe inside its cell", () => {
    expect(toSpeechText("| Cmd | Meaning |\n|---|---|\n| a \\| b | either |")).toBe(
      "Cmd: a | b. Meaning: either."
    )
  })

  it("speaks a table written without outer pipes with its column names", () => {
    const spoken = toSpeechText("Property | TCP | UDP\n--|--|--\nConnection | Handshake | None")

    expect(spoken).toBe("Property: Connection. TCP: Handshake. UDP: None.")
  })

  it("leaves a prose line that merely contains a pipe alone", () => {
    expect(toSpeechText("Use a | b to pipe output.")).toBe("Use a | b to pipe output.")
  })

  it("keeps the blank line before a bullet list", () => {
    expect(toSpeechText("Intro.\n\n- first\n- second")).toBe("Intro.\n\nfirst\nsecond")
  })

  it("does not read a bare citation aloud", () => {
    expect(toSpeechText("It was 82% effective [Source: cdc.gov] last season.")).toBe(
      "It was 82% effective last season."
    )
  })

  it("keeps the number on a prose line that starts with a year", () => {
    expect(toSpeechText("2024. was the first season.")).toBe("2024. was the first season.")
  })

  it("speaks a link's text, not its URL", () => {
    expect(toSpeechText("Effective [Source](https://cdc.gov/rsv) in season one")).toBe(
      "Effective Source in season one"
    )
  })

  it("drops emphasis and code markers", () => {
    expect(toSpeechText("Protection was **82%** and `waned`")).toBe("Protection was 82% and waned")
  })

  it("drops list bullets", () => {
    expect(toSpeechText("- First point\n- Second point")).toBe("First point\nSecond point")
  })

  it("leaves ordinary prose untouched", () => {
    expect(toSpeechText("Pick TCP when every byte matters.")).toBe("Pick TCP when every byte matters.")
  })
})
