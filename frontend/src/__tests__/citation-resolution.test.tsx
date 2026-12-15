import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"

import { AnswerBody } from "@/components/research/answer-body"

const CITATIONS = [
  { domain: "cdc.gov", url: "https://www.cdc.gov/rsv/vaccines/older-adults.html" },
  { domain: "nejm.org", url: "https://www.nejm.org/doi/full/10.1056/NEJMoa2306000" },
  { domain: "thelancet.com", url: "https://www.thelancet.com/journals/lancet/rsv-durability" },
  { domain: "fda.gov", url: "https://www.fda.gov/vaccines/rsv" },
  { domain: "pubmed.ncbi.nlm.nih.gov", url: "http://pubmed.ncbi.nlm.nih.gov/12345678/" },
]

const PRODUCTION_SOURCES = [
  { domain: "blog.truneb.com", url: "https://blog.truneb.com/rsv" },
  { domain: "scienceinsights.org", url: "https://scienceinsights.org/rsv" },
  { domain: "www.youtube.com", url: "https://www.youtube.com/watch?v=abc" },
  { domain: "www.gov.im", url: "https://www.gov.im/rsv" },
  { domain: "weence.com", url: "https://weence.com/rsv" },
]

// Shaped like the production answer: one real citation, one invented domain.
const ANSWER = `
Vaccination was 95% effective against emergency department visits or hospitalization
[Source: cdc.gov](https://www.cdc.gov/rsv/vaccines/older-adults.html).

Protection fell to 82% by the second season [Source: domain.com](https://domain.com/rsv),
and waning continued thereafter [Source: domain.com](https://domain.com/rsv).
`

const hrefs = (c: HTMLElement) => Array.from(c.querySelectorAll("a")).map((a) => a.getAttribute("href"))

afterEach(cleanup)

describe("inline citation resolution", () => {
  it("renders a citation that matches a source record as a real link", () => {
    const { container } = render(<AnswerBody content={ANSWER} citations={CITATIONS} />)

    expect(hrefs(container)).toContain("https://www.cdc.gov/rsv/vaccines/older-adults.html")
  })

  it("never links a citation that is in no source record", () => {
    const { container } = render(<AnswerBody content={ANSWER} citations={CITATIONS} />)

    expect(hrefs(container).some((h) => h?.includes("domain.com"))).toBe(false)
  })

  it("keeps the claim text and marks the unresolvable citation as unverified", () => {
    const { container } = render(<AnswerBody content={ANSWER} citations={CITATIONS} />)

    expect(container.textContent).toContain("82%")
    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(2)
    expect(screen.getAllByText(/unverified source/i).length).toBeGreaterThan(0)
  })

  it("resolves a citation whose URL differs only by www, scheme or trailing slash", () => {
    const content = [
      "[Source: cdc.gov](https://cdc.gov/rsv/vaccines/older-adults.html)",
      "[Source: nejm.org](https://www.nejm.org/doi/full/10.1056/NEJMoa2306000/)",
      "[Source: pubmed.ncbi.nlm.nih.gov](https://pubmed.ncbi.nlm.nih.gov/12345678/)",
    ].join("\n\n")

    const { container } = render(<AnswerBody content={content} citations={CITATIONS} />)

    expect(hrefs(container)).toHaveLength(3)
    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(0)
  })

  it("treats a malformed link as unverified instead of crashing", () => {
    const { container } = render(
      <AnswerBody content="A claim [Source: cdc.gov](notaurl)." citations={CITATIONS} />
    )

    expect(hrefs(container)).toHaveLength(0)
    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(1)
  })

  it("marks every citation unverified when the answer carries no source records", () => {
    const { container } = render(<AnswerBody content={ANSWER} citations={[]} />)

    expect(hrefs(container)).toHaveLength(0)
    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(3)
  })

  it("leaves text that is not a link alone", () => {
    const { container } = render(
      <AnswerBody content="Still streaming [Source: cdc.g" citations={CITATIONS} />
    )

    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(0)
    expect(container.textContent).toContain("Still streaming")
  })

  it("does not execute raw HTML from the answer", () => {
    ;(window as unknown as { __xss_fired?: boolean }).__xss_fired = false
    const { container } = render(
      <AnswerBody
        content={'<img src="x" onerror="window.__xss_fired = true" />'}
        citations={CITATIONS}
      />
    )

    expect(container.querySelector("img")).toBeNull()
    expect((window as unknown as { __xss_fired?: boolean }).__xss_fired).toBe(false)
  })
  it("marks a citation written without its URL, as production answer 8d91d273 did", () => {
    // Verbatim from the stored report: the placeholder, with the URL half dropped.
    const content =
      "A recent FDA study highlighted that RSV vaccines reduced hospitalization rates by 82% " +
      "during the 2023-24 respiratory virus season [Source: domain.com]."

    const { container } = render(<AnswerBody content={content} citations={PRODUCTION_SOURCES} />)

    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(1)
    expect(container.textContent).toContain("82%")
    expect(container.textContent).toMatch(/unverified source/i)
  })

  it("marks a URL-less citation even when its domain is one of the sources", () => {
    // A bare domain says nothing about which page backs the claim.
    const { container } = render(
      <AnswerBody content="A claim [Source: weence.com]." citations={PRODUCTION_SOURCES} />
    )

    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(1)
  })

  it("marks the citation form the current prompt produces when the URL is missing", () => {
    // The prompt asks for [Source](URL); dropping the URL leaves a bare [Source].
    const { container } = render(
      <AnswerBody content="RSV vaccines reduced hospitalization by 82% [Source]." citations={PRODUCTION_SOURCES} />
    )

    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(1)
    expect(container.textContent).toContain("82%")
  })

  it("marks a citation nested inside bold text or a heading", () => {
    const content = "### Waning [Source: domain.com]\n\n- **95% effective [Source: domain.com]**"

    const { container } = render(<AnswerBody content={content} citations={PRODUCTION_SOURCES} />)

    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(2)
  })

  it("does not treat two URLs that differ only by query string as the same source", () => {
    const content = "A claim [Source](https://www.youtube.com/watch?v=EVIL)."

    const { container } = render(<AnswerBody content={content} citations={PRODUCTION_SOURCES} />)

    expect(container.querySelectorAll("a")).toHaveLength(0)
    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(1)
  })

  it("links the record's exact URL when the model wrote a variant of it", () => {
    const citations = [{ domain: "cdc.gov", url: "https://www.cdc.gov/rsv/older-adults?tab=data" }]
    const content = "A claim [Source](http://cdc.gov/rsv/older-adults/?tab=data)."

    const { container } = render(<AnswerBody content={content} citations={citations} />)

    expect(container.querySelector("a")?.getAttribute("href")).toBe(
      "https://www.cdc.gov/rsv/older-adults?tab=data"
    )
    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(0)
  })

  it("marks URL-less citations inside list items too", () => {
    const content = "- RSV vaccines reach 95% effectiveness [Source: domain.com]\n- A second point"

    const { container } = render(<AnswerBody content={content} citations={PRODUCTION_SOURCES} />)

    expect(container.querySelectorAll("li [data-unverified-citation]")).toHaveLength(1)
  })
  it("labels a resolved citation from the source record, not from what the model wrote", () => {
    // The model copied the prompt's placeholder into the link text but got the URL right.
    const content = "A claim [Source: DOMAIN](https://www.cdc.gov/rsv/vaccines/older-adults.html)."

    const { container } = render(<AnswerBody content={content} citations={CITATIONS} />)

    const link = container.querySelector("a")
    expect(link?.getAttribute("href")).toBe("https://www.cdc.gov/rsv/vaccines/older-adults.html")
    expect(link?.textContent).toBe("Source: cdc.gov")
    expect(container.textContent).not.toContain("DOMAIN")
  })

  it("labels a verified link from the record whatever text the model wrote", () => {
    const content = "See [Reuters](https://www.cdc.gov/rsv/vaccines/older-adults.html)."

    const { container } = render(<AnswerBody content={content} citations={CITATIONS} />)

    expect(container.querySelector("a")?.textContent).toBe("Source: cdc.gov")
    expect(container.textContent).not.toContain("Reuters")
  })

  it("does not match a source on a different port of the same host", () => {
    const citations = [{ domain: "example.org", url: "https://example.org:8443/report" }]

    const other = render(<AnswerBody content="A claim [Source](https://example.org/report)." citations={citations} />)
    expect(other.container.querySelectorAll("a")).toHaveLength(0)
    expect(other.container.querySelectorAll("[data-unverified-citation]")).toHaveLength(1)

    const same = render(<AnswerBody content="A claim [Source](https://example.org:8443/report)." citations={citations} />)
    expect(same.container.querySelectorAll("a")).toHaveLength(1)
  })

  it.each([
    ["bold", "A claim [Source **Reuters**] here."],
    ["italic and bold", "A claim [Source: *Reuters* and **AP**] here."],
    ["code", "A claim [Source `reuters.com`] here."],
  ])("marks a URL-less citation split by %s formatting as one unverified citation", (_name, content) => {
    const { container } = render(<AnswerBody content={content} citations={CITATIONS} />)

    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(1)
    expect(container.textContent).toMatch(/\[Source.*\] \[unverified source\] here\./)
  })

  it("leaves an unclosed bracket followed by bold text alone", () => {
    const { container } = render(<AnswerBody content="See [Source of **truth** for more." citations={CITATIONS} />)

    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(0)
  })

  it("does not swallow a real link that follows an open bracket", () => {
    const content = "See [Source of **truth** and [Source](https://www.cdc.gov/rsv/vaccines/older-adults.html)."

    const { container } = render(<AnswerBody content={content} citations={CITATIONS} />)

    expect(container.querySelectorAll("a")).toHaveLength(1)
  })

  it.each(["####", "#####", "######"])("marks a URL-less citation in a %s heading", (hashes) => {
    const { container } = render(<AnswerBody content={`${hashes} Waning [Source: domain.com]`} citations={CITATIONS} />)

    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(1)
  })
  it("marks nothing yet when tokens arrive before the sources event", () => {
    // page.tsx mounts AnswerBody with [] until the sources event lands mid-stream.
    const streaming = "The vaccine was 76% effective [Source](https://www.cdc.gov/rsv/x"

    const { container } = render(<AnswerBody content={streaming} citations={[]} />)

    expect(container.querySelectorAll("a")).toHaveLength(0)
    expect(container.textContent).toContain("76%")
  })

  it("resolves a follow-up's citations carried from the earlier turn", () => {
    const content = "As noted [Source](https://www.cdc.gov/rsv/vaccines/older-adults.html)."

    const { container } = render(<AnswerBody content={content} citations={CITATIONS} />)

    expect(container.querySelector("a")?.getAttribute("href")).toBe(
      "https://www.cdc.gov/rsv/vaccines/older-adults.html"
    )
    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(0)
  })
  it("marks a numbered citation that lost its URL, the form the model actually writes", () => {
    // Live answers use [Source 3](url) despite the prompt asking for [Source](url).
    const { container } = render(
      <AnswerBody content="Protection wanes after a year [Source 3]." citations={CITATIONS} />
    )

    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(1)
  })

  it("leaves an unrelated bracketed word alone", () => {
    const { container } = render(
      <AnswerBody content="See the Sources panel [Sources] below." citations={CITATIONS} />
    )

    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(0)
  })
  it("checks a citation inside a table cell like any other", () => {
    const content = [
      "| Finding | Source |",
      "|---------|--------|",
      "| 76% effective | [Source](https://www.cdc.gov/rsv/vaccines/older-adults.html) |",
      "| 82% effective | [Source: domain.com] |",
    ].join("\n")

    const { container } = render(<AnswerBody content={content} citations={CITATIONS} />)

    expect(container.querySelector("td a")?.getAttribute("href")).toBe(
      "https://www.cdc.gov/rsv/vaccines/older-adults.html"
    )
    expect(container.querySelectorAll("td [data-unverified-citation]")).toHaveLength(1)
  })

  it("leaves a footnote reference and its back-reference alone", () => {
    const { container } = render(
      <AnswerBody
        content={"A claim.[^1]\n\n[^1]: The note."}
        citations={CITATIONS}
      />
    )

    expect(container.querySelectorAll("a").length).toBeGreaterThan(0)
    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(0)
  })

  it.each([
    ["a forged footnote reference", "76% effective [Source](#user-content-fn-1)."],
    ["a forged footnote back-reference", "76% effective [Source](#user-content-fnref-1)."],
  ])("does not let %s pass as a verified citation", (_name, content) => {
    const { container } = render(<AnswerBody content={content} citations={CITATIONS} />)

    expect(container.querySelectorAll("a")).toHaveLength(0)
    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(1)
  })

  it("leaves both links of a real footnote as plain anchors", () => {
    const { container } = render(
      <AnswerBody content={"A claim.[^1]\n\n[^1]: The note."} citations={CITATIONS} />
    )

    const hrefs = Array.from(container.querySelectorAll("a")).map((a) => a.getAttribute("href"))
    expect(hrefs).toHaveLength(2)
    expect(hrefs.every((h) => h?.startsWith("#user-content-fn"))).toBe(true)
    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(0)
  })

  it("still checks a link written inside a real footnote definition", () => {
    const { container } = render(
      <AnswerBody
        content={"A claim.[^1]\n\n[^1]: Details [Source](https://unlisted.example/x)."}
        citations={CITATIONS}
      />
    )

    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(1)
  })

  it("does not trust raw HTML that imitates the footnote marker", () => {
    const { container } = render(
      <AnswerBody content={'76% effective <a data-footnote-ref href="#x">Source</a>.'} citations={CITATIONS} />
    )

    expect(container.querySelectorAll("a")).toHaveLength(0)
  })

  it.each([
    ["an empty anchor", "76% effective [Source](#)."],
    ["a made-up anchor", "76% effective [Source](#cdc.gov)."],
    ["a mail link", "76% effective [Source](mailto:a@b.co)."],
  ])("does not let %s pass as a verified citation", (_name, content) => {
    const { container } = render(<AnswerBody content={content} citations={CITATIONS} />)

    expect(container.querySelectorAll("a")).toHaveLength(0)
    expect(container.querySelectorAll("[data-unverified-citation]")).toHaveLength(1)
  })
})
