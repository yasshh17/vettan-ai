import { describe, expect, it } from "vitest"

import { trimIncompleteMarkdown } from "@/lib/streaming-markdown"

describe("trimIncompleteMarkdown", () => {
  it("hides a half-written link", () => {
    expect(trimIncompleteMarkdown("A claim [Source](https://ex")).toBe("A claim ")
  })

  it("hides an unbalanced bold run", () => {
    expect(trimIncompleteMarkdown("Protection is **high")).toBe("Protection is ")
  })

  it("hides a table header row before its delimiter arrives", () => {
    const text = "Intro paragraph.\n\n| Property | TCP | UDP |"

    expect(trimIncompleteMarkdown(text)).toBe("Intro paragraph.\n\n")
  })

  it("keeps a table once the delimiter row has arrived", () => {
    const text = "Intro.\n\n| Property | TCP |\n|---|---|\n| Connection | Handshake |"

    expect(trimIncompleteMarkdown(text)).toBe(text)
  })

  it("hides a table whose delimiter row is still being typed", () => {
    expect(trimIncompleteMarkdown("| Property | TCP |\n|---|")).toBe("")
  })

  it("hides a table header that has only just ended its line", () => {
    expect(trimIncompleteMarkdown("Intro.\n\n| Property | TCP |\n")).toBe("Intro.\n\n")
  })

  it("keeps a table whose last row is still arriving", () => {
    const text = "| Property | TCP |\n|---|---|\n| Connection | Hand"

    expect(trimIncompleteMarkdown(text)).toBe(text)
  })

  it("does not slice inside a table when a cell holds bold text", () => {
    const text = "| Property | TCP |\n|---|---|\n| Speed | **fast** |\n| Order | **kept"

    expect(trimIncompleteMarkdown(text)).toContain("|---|---|")
    expect(trimIncompleteMarkdown(text)).toContain("**fast**")
  })

  it("keeps the rows after a bare citation inside a streaming table", () => {
    const text = "| A | B |\n|---|---|\n| 1 | [Source: x] |\n| 2 | 3 |\n| 4 | 5 |"

    expect(trimIncompleteMarkdown(text)).toBe(text)
  })

  it("keeps a closed bracket in prose", () => {
    expect(trimIncompleteMarkdown("A claim [Source: x] and more")).toBe("A claim [Source: x] and more")
  })

  it("still hides a link whose URL has started but not finished", () => {
    expect(trimIncompleteMarkdown("A claim [Source](https://ex")).toBe("A claim ")
  })

  it("hides a bracket that has not closed yet", () => {
    expect(trimIncompleteMarkdown("A claim [Sour")).toBe("A claim ")
  })

  it("leaves ordinary prose untouched", () => {
    expect(trimIncompleteMarkdown("Plain text with no markup.")).toBe("Plain text with no markup.")
  })
})
