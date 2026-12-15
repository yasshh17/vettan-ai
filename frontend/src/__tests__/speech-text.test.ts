import { describe, expect, it } from "vitest"

import { toSpeechText } from "@/lib/speech-text"

describe("toSpeechText", () => {
  it("drops heading markers but keeps the heading", () => {
    expect(toSpeechText("## How they differ")).toBe("How they differ")
  })

  it("reads a table row as a sentence", () => {
    const answer = "| Property | TCP |\n|---|---|\n| Connection | Handshake first |"

    const spoken = toSpeechText(answer)

    expect(spoken).not.toContain("|")
    expect(spoken).not.toContain("---")
    expect(spoken).toContain("Connection. TCP: Handshake first.")
  })

  it("names the column each table value belongs to", () => {
    const answer = "| Property | TCP | UDP |\n|---|---|---|\n| Connection | Handshake first | None |"

    expect(toSpeechText(answer)).toBe("Connection. TCP: Handshake first. UDP: None.")
  })

  it("says an empty cell instead of shifting the columns", () => {
    const answer = "| Property | TCP | UDP |\n|---|---|---|\n| Ordering | | Not guaranteed |"

    expect(toSpeechText(answer)).toBe("Ordering. TCP: none. UDP: Not guaranteed.")
  })

  it("strips a delimiter row that ends the text", () => {
    const spoken = toSpeechText("| A | B |\n|---|---|")

    expect(spoken).not.toContain("---")
    expect(spoken).not.toContain("|")
  })

  it("skips a table row that held only a citation", () => {
    const answer = "| Property | TCP |\n|---|---|\n| [Source: cdc.gov] | |\n| Speed | Slower |"

    expect(toSpeechText(answer)).toBe("Speed. TCP: Slower.")
  })

  it("does not read a bare citation aloud", () => {
    expect(toSpeechText("It was 82% effective [Source: cdc.gov] last season.")).toBe(
      "It was 82% effective  last season."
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
