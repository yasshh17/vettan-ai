import { describe, expect, it } from "vitest"

import { trimIncompleteMarkdown } from "@/lib/streaming-markdown"

describe("trimIncompleteMarkdown", () => {
  it("hides a half-written link", () => {
    expect(trimIncompleteMarkdown("A claim [Source](https://ex")).toBe("A claim ")
  })

  it("drops an unfinished bold marker but keeps the text after it", () => {
    expect(trimIncompleteMarkdown("Protection is **high")).toBe("Protection is high")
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

  it("does not let a literal ** in an earlier paragraph hide the rest of the stream", () => {
    const text = "The result scales as x**2 in practice.\n\nThe next paragraph is still arriving"

    expect(trimIncompleteMarkdown(text)).toBe(text)
  })

  it("does not let a literal [ in an earlier paragraph hide the rest of the stream", () => {
    const text = "Index the array with arr[0 to start.\n\nThe next paragraph is still arriving"

    expect(trimIncompleteMarkdown(text)).toBe(text)
  })

  it("drops the marker only in the paragraph being written", () => {
    expect(trimIncompleteMarkdown("First paragraph.\n\nProtection is **high")).toBe(
      "First paragraph.\n\nProtection is high"
    )
  })

  it("keeps the whole paragraph after a literal ** inside a word", () => {
    const text = "The result is x**2 and then a long explanation continues"

    expect(trimIncompleteMarkdown(text)).toBe(text)
  })

  it("keeps the whole paragraph after a [ that is not a link", () => {
    const text = "Use arr[0 and then a long explanation continues"

    expect(trimIncompleteMarkdown(text)).toBe(text)
  })

  it.each([
    ["a citation still being typed", "A claim [Sour", "A claim "],
    ["a bare citation without its bracket", "A claim [Source: cdc", "A claim "],
    ["a link whose URL has started", "A claim [the study](https://ex", "A claim "],
  ])("still hides %s", (_name, text, expected) => {
    expect(trimIncompleteMarkdown(text)).toBe(expected)
  })

  it("leaves code inside an open fence alone", () => {
    const text = "```js\nconst a = arr[0] + **x\n\nstill inside the fence [0"

    expect(trimIncompleteMarkdown(text)).toBe(text)
  })

  it("hides a table written without outer pipes until its rows arrive", () => {
    expect(trimIncompleteMarkdown("Intro.\n\nProperty | TCP")).toBe("Intro.\n\n")
    expect(trimIncompleteMarkdown("Intro.\n\nProperty | TCP\n--|")).toBe("Intro.\n\n")
  })

  it("keeps a table without outer pipes once a row follows the delimiter", () => {
    const text = "Intro.\n\nProperty | TCP\n--|--\nConnection | Hand"

    expect(trimIncompleteMarkdown(text)).toBe(text)
  })

  it("does not treat an escaped pipe as a table", () => {
    const text = "Write a\\|b to show a literal pipe"

    expect(trimIncompleteMarkdown(text)).toBe(text)
  })

  it("leaves ordinary prose untouched", () => {
    expect(trimIncompleteMarkdown("Plain text with no markup.")).toBe("Plain text with no markup.")
  })
})
