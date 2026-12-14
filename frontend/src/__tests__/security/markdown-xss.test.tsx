/**
 * Answers go through AnswerBody. Raw HTML must never execute and a dangerous href must never
 * become a live anchor. If this fails, rehype-raw was added without a sanitizer, or the link
 * override started trusting the model's href.
 */
import { describe, expect, it } from "vitest"
import { render } from "@testing-library/react"

import { AnswerBody } from "@/components/research/answer-body"

const CITATIONS = [{ domain: "example.com", url: "https://example.com/page" }]

// Shaped like a real answer; sources can inject text into it.
const MALICIOUS_AGENT_ANSWER = `
Based on the sources, this candidate is a strong fit.

<img src="x" onerror="window.__xss_fired = true" />
<svg onload="window.__xss_fired = true"></svg>

[Source](https://example.com/page)
`

const render_ = (content: string) => render(<AnswerBody content={content} citations={CITATIONS} />)

describe("agent answer rendering (XSS regression)", () => {
  it("never mounts an <img> or <svg> element with an event handler from agent output", () => {
    const { container } = render_(MALICIOUS_AGENT_ANSWER)

    expect(container.querySelector("img")).toBeNull()
    expect(container.querySelector("svg")).toBeNull()
  })

  it("shows the raw markup as visible text instead of silently dropping it", () => {
    expect(render_(MALICIOUS_AGENT_ANSWER).container.textContent).toContain("onerror")
  })

  it("never mounts an inline event-handler attribute", () => {
    const { container } = render_(MALICIOUS_AGENT_ANSWER)

    const handlers = Array.from(container.querySelectorAll("*")).flatMap((el) =>
      el.getAttributeNames().filter((name) => name.startsWith("on"))
    )
    expect(handlers).toEqual([])
  })

  it("still renders legitimate citation links as real, clickable anchors", () => {
    const { container } = render_(MALICIOUS_AGENT_ANSWER)

    expect(container.querySelector("a")?.getAttribute("href")).toBe("https://example.com/page")
  })

  it("never renders a javascript: href as a link", () => {
    const { container } = render_("A claim [Source](javascript:alert(1)).")

    expect(container.querySelector("a")).toBeNull()
    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(1)
  })

  it("never renders a data: href as a link", () => {
    const { container } = render_("A claim [Source](data:text/html,<script>alert(1)</script>).")

    expect(container.querySelector("a")).toBeNull()
  })
})
