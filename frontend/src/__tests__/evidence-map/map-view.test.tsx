import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { EvidenceMapView } from "@/components/evidence-map/evidence-map-view"
import type { EvidenceMap } from "@/components/evidence-map/types"
import exampleJson from "@/content/evidence-map-example.json"
import browsersJson from "../fixtures/evidence-map/browsers.json"
import cancerJson from "../fixtures/evidence-map/cancer-vaccines.json"
import catJson from "../fixtures/evidence-map/cat-hand-made.json"
import ragJson from "../fixtures/evidence-map/rag.json"

const rag = ragJson as unknown as EvidenceMap
const browsers = browsersJson as unknown as EvidenceMap
const cancer = cancerJson as unknown as EvidenceMap
const catHandMade = catJson as unknown as EvidenceMap

function setScreen(desktop: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: desktop && query.includes("min-width"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia
}

const onClose = vi.fn()
const show = (map: EvidenceMap) => render(<EvidenceMapView map={map} onClose={onClose} />)
const stepButton = (label: string) => screen.getByRole("button", { name: new RegExp(`^${label}`) })

beforeEach(() => {
  setScreen(true)
  onClose.mockReset()
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(cleanup)

const withQuote = (quote: Record<string, unknown>, step: Record<string, unknown> = {}) => ({
  ...rag,
  steps: rag.steps.map((s, i) => (i === 0 ? { ...s, ...step, quotes: [{ source_id: rag.sources[0].id, ...quote }] } : s)),
}) as EvidenceMap

function passageFor(quote: Record<string, unknown>, step: Record<string, unknown> = {}) {
  show(withQuote(quote, step))
  fireEvent.click(stepButton("Core components and data flow in RAG"))
  return screen.getByRole("complementary", { name: "Evidence" }).querySelector("blockquote")!
}

describe("EvidenceMapView layout", () => {
  it("numbers the groups when the map is ordered", () => {
    show(rag)
    const headings = screen.getAllByRole("heading", { level: 2 })
    expect(headings[0]).toHaveTextContent(/^1Overview of RAG Architecture/)
    expect(headings[4]).toHaveTextContent(/^5Real-World Applications/)
  })

  it("leaves the groups unnumbered when the map is unordered", () => {
    show(browsers)
    expect(screen.getAllByRole("heading", { level: 2 })[0].textContent).not.toMatch(/^\d/)
  })

  it("counts steps without the things to know", () => {
    show(rag)
    expect(screen.getByText("7 steps · 4 of 5 sources used: 3 web pages, 1 search excerpt")).toBeInTheDocument()
  })

  it("opens Things to know by default", () => {
    show(rag)
    const heading = screen.getByRole("heading", { name: "Things to know" })
    expect(heading.closest("details")).toHaveAttribute("open")
    expect(heading.closest("summary")).toHaveTextContent(/Things to know\s*· 2/)
  })

  it("hides Things to know when there are none", () => {
    show({ ...rag, things_to_know: [] })
    expect(screen.queryByText("Things to know")).toBeNull()
  })

  it("shows a short word on a row only when the step isn't Supported", () => {
    show(rag)
    expect(stepButton("Core components and data flow in RAG")).toHaveTextContent(/Partial$/)
    expect(stepButton("Semantic similarity search in vector database")).not.toHaveTextContent("Supported")
  })

  it("gives every row its full status for screen readers", () => {
    show(catHandMade)
    for (const step of catHandMade.steps) {
      const full = { supported: "Supported", partial: "Partially supported", contradicted: "Contradicted",
        conflicting: "Conflicting evidence", insufficient: "Insufficient evidence" }[step.status]
      expect(screen.getByRole("button", { name: `${step.label}. ${full}` })).toBeInTheDocument()
    }
    expect(screen.getByRole("button", { name: "How risky the surgery is. Sources disagree" })).toBeInTheDocument()
  })

  it("keeps a group's step count on the same line as the end of its title", () => {
    for (const desktop of [true, false]) {
      setScreen(desktop)
      show(rag)
      for (const heading of screen.getAllByRole("heading", { level: 2 }).filter((h) => /· \d+$/.test(h.textContent!))) {
        expect(heading.className).not.toMatch(/flex/)
        expect(heading.lastElementChild!.className).toContain("whitespace-nowrap")
      }
      cleanup()
    }
  })

  it("wraps long labels instead of cutting them off", () => {
    const label = "A very long step label that keeps going well past the width of a single column on the map screen"
    show({ ...rag, steps: rag.steps.map((s, i) => (i === 0 ? { ...s, label } : s)) })
    const text = within(stepButton(label)).getByText(label)
    expect(text.className).toContain("[overflow-wrap:anywhere]")
    expect(text.className).not.toMatch(/truncate|ellipsis|line-clamp|nowrap/)
  })

  it("draws Things to know and the Partial, Conflicting and gap marks in the caution colour", () => {
    show(catHandMade)
    expect(screen.getByRole("heading", { name: "Things to know" }).closest("details")!.className).toContain("border-v-caution/45")
    expect(stepButton("Surgery for congenital").querySelector('[aria-hidden="true"]')!.className).toContain("border-v-caution")
    expect(screen.getByRole("button", { name: /^How risky/ }).querySelector('[aria-hidden="true"]')!.className).toContain("border-v-caution")
    expect(screen.getByRole("button", { name: /^Long-term outcomes/ }).querySelector('[aria-hidden="true"]')!.className).toContain("border-v-caution")
  })

  it("keeps the reading order the same as the visual order: groups, then Things to know, then the key", () => {
    show(rag)
    const names = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)
    expect(names.slice(-2)).toEqual(["Things to know", "Key"])
    expect(names.slice(0, 5).map((n) => n![0])).toEqual(["1", "2", "3", "4", "5"])
  })

  it("packs the boxes down at most three columns, so short groups leave no gaps", () => {
    show(rag)
    const key = screen.getByRole("heading", { name: "Key" }).closest("details")!
    const layout = key.parentElement!
    expect(layout.className).toContain("[columns:3_14rem]")
    expect(layout.className).toContain("[&>*]:break-inside-avoid")
    expect(layout.children.length).toBeGreaterThan(2)
  })

  it("has a key with the statuses on the map and no arrows", () => {
    show(catHandMade)
    const key = screen.getByRole("heading", { name: "Key" }).closest("details")!
    expect(key).toHaveAttribute("open")
    for (const word of ["Supported", "Partially supported", "Contradicted", "Conflicting evidence", "Not described in the sources"]) {
      expect(within(key).getByText(word)).toBeInTheDocument()
    }
    expect(key.textContent).not.toMatch(/arrow/i)
  })

  it("keeps Supported in the key even when no step is Supported", () => {
    show({ ...rag, steps: rag.steps.map((s) => ({ ...s, status: "partial" as const })) })
    const key = screen.getByRole("heading", { name: "Key" }).closest("details")!
    expect(within(key).getByText("Supported")).toBeInTheDocument()
  })
})

describe("EvidenceMapView evidence", () => {
  it("shows a step's status, reason and quotes in the panel", () => {
    show(rag)
    fireEvent.click(stepButton("Core components and data flow in RAG"))

    const panel = screen.getByRole("complementary", { name: "Evidence" })
    expect(within(panel).getByText("Step 1 of 7 · Overview of RAG Architecture")).toBeInTheDocument()
    expect(within(panel).getByText("Partially supported")).toBeInTheDocument()
    expect(within(panel).getByText(rag.steps[0].reason)).toBeInTheDocument()
    expect(within(panel).getByText(rag.steps[0].quotes[0].text)).toBeInTheDocument()
    expect(stepButton("Core components and data flow in RAG")).toHaveAttribute("aria-pressed", "true")
  })

  it("says when a source was read only from its search excerpt", () => {
    show(rag)
    fireEvent.click(stepButton("Applications in healthcare"))
    const panel = screen.getByRole("complementary", { name: "Evidence" })
    expect(within(panel).getByText("Search excerpt only")).toBeInTheDocument()
  })

  it("says when a source was read only as an abstract (hand-made fixture)", () => {
    show(catHandMade)
    fireEvent.click(stepButton("Complications from intestinal blockage surgery"))
    const panel = screen.getByRole("complementary", { name: "Evidence" })
    expect(within(panel).getByText("Abstract only")).toBeInTheDocument()
  })

  it("says a page was read when it wasn't only an excerpt or abstract", () => {
    show(rag)
    fireEvent.click(stepButton("Semantic similarity search"))
    const panel = screen.getByRole("complementary", { name: "Evidence" })
    expect(within(panel).queryByText(/excerpt only|Abstract only/)).toBeNull()
    expect(within(panel).getAllByText("Page read").length).toBeGreaterThan(0)
    expect(within(panel).getAllByRole("link")[0]).toHaveAttribute("rel", "noopener noreferrer")
    expect(within(panel).getAllByRole("link")[0]).toHaveAttribute("target", "_blank")
  })

  it("marks only the cited sentence that supports the step and adds no other text", () => {
    const quote = { source_id: rag.sources[0].id, text: "First cited. Second cited.", units: ["First cited.", "Second cited."], support: [1] }
    show({ ...rag, steps: rag.steps.map((s, i) => (i === 0 ? { ...s, quotes: [quote] } : s)) })
    fireEvent.click(stepButton("Core components and data flow in RAG"))
    const passage = screen.getByRole("complementary", { name: "Evidence" }).querySelector("blockquote")!
    expect([...passage.querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["Second cited."])
    expect(passage.textContent).toBe("“First cited. Second cited.”")
  })

  it("marks nothing when the API doesn't say which sentence supports the step", () => {
    expect(passageFor({ text: "First cited. Second cited.", units: ["First cited.", "Second cited."] }).querySelectorAll("mark")).toHaveLength(0)
  })

  it("marks nothing when every cited sentence supports the step", () => {
    const passage = passageFor({ text: "First cited. Second cited.", units: ["First cited.", "Second cited."], support: [0, 1] })
    expect(passage.querySelectorAll("mark")).toHaveLength(0)
    expect(passage.textContent).toBe("“First cited. Second cited.”")
  })

  it("marks the right sentence when a blank one before it is dropped", () => {
    const passage = passageFor({ text: "\\ A one. B two.", units: ["\\", "A one.", "B two."], support: [2] })
    expect([...passage.querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["B two."])
  })

  it("ignores a support index past the last sentence", () => {
    const passage = passageFor({ text: "A one. B two.", units: ["A one.", "B two."], support: [5] })
    expect(passage.querySelectorAll("mark")).toHaveLength(0)
    expect(passage.className).toContain("text-v-ink-body")
  })

  it("emphasises the word a Partial reason names", () => {
    const passage = passageFor(
      { text: "Results may vary. Weight loss was similar.", units: ["Results may vary.", "Weight loss was similar."] },
      { status: "partial", reason: 'The source says "may"; the step leaves it out.' }
    )
    expect([...passage.querySelectorAll("strong")].map((m) => m.textContent)).toEqual(["may"])
    expect(passage.textContent).toBe("“Results may vary. Weight loss was similar.”")
  })

  it("doesn't emphasise a word inside a longer one", () => {
    const passage = passageFor(
      { text: "In May the result was mayhem." },
      { status: "partial", reason: 'The source says "may"; the step leaves it out.' }
    )
    expect(passage.querySelectorAll("strong")).toHaveLength(0)
  })

  it("drops markdown escape backslashes from a quote", () => {
    const passage = passageFor({ text: "\\ For fat loss, IF may help \\ and 1\\. stays" })
    expect(passage.textContent).toBe("“For fat loss, IF may help and 1. stays”")
  })

  it("shows a table row's column names and cleans a pipe row", () => {
    show(withQuote({ text: "| Productivity | Depends on extensions | Built-in tools |", columns: "Feature | Traditional | AI Browser" }))
    fireEvent.click(stepButton("Core components and data flow in RAG"))
    const panel = screen.getByRole("complementary", { name: "Evidence" })
    expect(within(panel).getByText("Feature · Traditional · AI Browser")).toBeInTheDocument()
    expect(panel.querySelector("blockquote")!.textContent).toBe("“Productivity · Depends on extensions · Built-in tools”")
  })

  it("leaves a comma row as written, since a cell can hold a comma", () => {
    const passage = passageFor({ text: "5,Dia,Mac, Windows,Free", columns: "# | Browser | Platforms | Price" })
    expect(passage.textContent).toBe("“5,Dia,Mac, Windows,Free”")
  })

  it("closes the panel with its close button and returns focus to the step", () => {
    show(rag)
    const step = stepButton("Core components and data flow in RAG")
    fireEvent.click(step)
    fireEvent.click(screen.getByRole("button", { name: "Close evidence" }))
    expect(screen.getByText("Pick a step to see the source passages behind it.")).toBeInTheDocument()
    expect(step).toHaveFocus()
  })

  it("counts only steps in the panel, never Things to know", () => {
    show(catHandMade)
    fireEvent.click(stepButton("Complications from intestinal blockage surgery"))
    expect(screen.getByText(new RegExp(`^Step \\d+ of ${catHandMade.steps.length} ·`))).toBeInTheDocument()
  })

  it("shows both sides of a dispute (hand-made fixture)", () => {
    show(catHandMade)
    fireEvent.click(screen.getByRole("button", { name: /^How risky the surgery is/ }))
    const panel = screen.getByRole("complementary", { name: "Evidence" })
    expect(within(panel).getByText("Conflicting evidence")).toBeInTheDocument()
    expect(within(panel).getByRole("heading", { name: "The surgery is risky and can lead to complications" })).toBeInTheDocument()
    expect(within(panel).getByRole("heading", { name: "The most serious risk is that the repair leaks" })).toBeInTheDocument()
  })

  it("shows a gap as not described, with no passage", () => {
    show(cancer)
    fireEvent.click(screen.getByRole("button", { name: /^NOUS-209 colorectal cancer prevention efficacy/ }))
    const panel = screen.getByRole("complementary", { name: "Evidence" })
    expect(within(panel).getByText("No passage in the sources covers this.")).toBeInTheDocument()
    expect(panel.querySelector("blockquote")).toBeNull()
  })
})

describe("EvidenceMapView example", () => {
  const example = exampleJson as unknown as EvidenceMap

  it("is marked as an example, credits the paper and says Back, not Back to answer", () => {
    render(<EvidenceMapView map={example} onClose={onClose} example />)
    expect(screen.getByText("Example")).toBeInTheDocument()
    const title = screen.getByRole("heading", { level: 1 })
    expect(title).toHaveAccessibleDescription(/not one of your answers\. Text from Kang et al\./)
    expect(screen.getByRole("link", { name: "CC BY 4.0" })).toHaveAttribute(
      "href",
      "https://creativecommons.org/licenses/by/4.0/"
    )
    fireEvent.click(screen.getByRole("button", { name: "Back" }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it("isn't said of a person's own map", () => {
    show(rag)
    expect(screen.queryByText("Example")).toBeNull()
    expect(screen.queryByText(/not one of your answers/)).toBeNull()
    expect(screen.getByRole("button", { name: "Back to answer" })).toBeInTheDocument()
  })

  it("quotes only sources it lists, and every step has a quote", () => {
    const ids = new Set(example.sources.map((s) => s.id))
    expect(example.steps.length).toBeGreaterThanOrEqual(6)
    for (const step of example.steps) {
      expect(step.quotes.length).toBeGreaterThan(0)
      for (const quote of step.quotes) expect(ids).toContain(quote.source_id)
    }
  })
})

describe("EvidenceMapView safety", () => {
  it("opens only http and https links", () => {
    const map = { ...rag, sources: rag.sources.map((s) => ({ ...s, url: "javascript:alert(1)" })) }
    show(map)
    fireEvent.click(stepButton("Semantic similarity search"))
    const panel = screen.getByRole("complementary", { name: "Evidence" })
    expect(within(panel).queryByRole("link")).toBeNull()
    expect(document.querySelector('a[href^="javascript"]')).toBeNull()
  })

  it("renders map text as plain text", () => {
    const label = '<script>alert(1)</script><img src=x onerror="alert(2)">'
    show({ ...rag, title: label, steps: rag.steps.map((s, i) => (i === 0 ? { ...s, label } : s)) })
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(label)
    expect(document.querySelector("script, img")).toBeNull()
  })
})

describe("EvidenceMapView keyboard and screen readers", () => {
  it("moves focus to the map title when it opens", () => {
    show(rag)
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus()
  })

  it("Back to answer and Esc both close the map", () => {
    show(rag)
    fireEvent.click(screen.getByRole("button", { name: "Back to answer" }))
    fireEvent.keyDown(window, { key: "Escape" })
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it("Esc on desktop closes the evidence panel first and returns focus to the step, then closes the map", () => {
    show(rag)
    const step = stepButton("Core components and data flow in RAG")
    fireEvent.click(step)
    fireEvent.keyDown(window, { key: "Escape" })
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByRole("button", { name: "Close evidence" })).toBeNull()
    expect(step).toHaveFocus()
    fireEvent.keyDown(window, { key: "Escape" })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it("Esc already handled by another layer, such as a dialog, leaves the map open", () => {
    show(rag)
    const claim = (e: KeyboardEvent) => e.preventDefault()
    window.addEventListener("keydown", claim, { capture: true })
    try {
      fireEvent.keyDown(window, { key: "Escape" })
    } finally {
      window.removeEventListener("keydown", claim, { capture: true })
    }
    expect(onClose).not.toHaveBeenCalled()
  })

  it("numbers a step by where it sits on screen, not by its place in the data", () => {
    show({ ...rag, steps: [...rag.steps.slice(1), rag.steps[0]] })
    fireEvent.click(stepButton("Core components and data flow in RAG"))
    expect(screen.getByText("Step 1 of 7 · Overview of RAG Architecture")).toBeInTheDocument()
  })

  it("starts the evidence panel at the top when another step is picked", () => {
    show(rag)
    fireEvent.click(stepButton("Core components and data flow in RAG"))
    const panel = screen.getByRole("complementary", { name: "Evidence" })
    panel.scrollTop = 400
    fireEvent.click(stepButton("Knowledge base preparation"))
    expect(panel.scrollTop).toBe(0)
  })

  it("steps are buttons that report whether they're selected", () => {
    show(rag)
    const lists = screen.getAllByRole("list", { name: "Steps" })
    expect(lists).toHaveLength(5)
    for (const button of lists.flatMap((list) => within(list).getAllByRole("button"))) {
      expect(button).toHaveAttribute("aria-pressed")
    }
  })
})

describe("EvidenceMapView on phones", () => {
  beforeEach(() => setScreen(false))

  it("uses a stacked outline and opens the evidence in a bottom sheet", () => {
    show(rag)
    expect(screen.queryByRole("complementary")).toBeNull()
    fireEvent.click(stepButton("Core components and data flow in RAG"))

    const sheet = screen.getByRole("dialog", { name: "Core components and data flow in RAG" })
    expect(within(sheet).getByText(rag.steps[0].quotes[0].text)).toBeInTheDocument()
  })

  it("scrolls the selected step into view above the sheet", async () => {
    show(rag)
    const step = stepButton("Core components and data flow in RAG")
    fireEvent.click(step)
    await new Promise((resolve) => requestAnimationFrame(resolve))
    expect(step.scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: "nearest" }))
    expect(step.className).toContain("scroll-mb-[62vh]")
  })

  it("other steps stay reachable while the sheet is open, and picking one switches the sheet", () => {
    show(rag)
    fireEvent.click(stepButton("Core components and data flow in RAG"))
    fireEvent.click(stepButton("Knowledge base preparation"))
    expect(screen.getByRole("dialog", { name: /^Knowledge base preparation/ })).toBeInTheDocument()
  })

  it("makes every row and button at least 44px tall", () => {
    show(catHandMade)
    for (const row of screen.getAllByRole("button", { pressed: false })) expect(row.className).toContain("min-h-11")
    expect(screen.getByRole("button", { name: "Back to answer" }).className).toMatch(/(^| )h-11( |$)/)
    for (const summary of document.querySelectorAll("summary")) expect(summary.className).toContain("min-h-11")
    fireEvent.click(stepButton("Complications from intestinal blockage surgery"))
    expect(screen.getByRole("button", { name: "Close" }).className).toContain("size-11")
  })

  it("puts the groups in collapsible sections that start open", () => {
    show(rag)
    const group = screen.getByRole("heading", { name: /Retrieval Phase/ })
    expect(group.closest("summary")).not.toBeNull()
    expect(group.closest("details")).toHaveAttribute("open")
  })

  it("Esc closes the sheet first, not the map", () => {
    show(rag)
    fireEvent.click(stepButton("Core components and data flow in RAG"))
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })

  it("returns focus to the picked step when the sheet closes", async () => {
    show(rag)
    const step = stepButton("Core components and data flow in RAG")
    fireEvent.click(step)
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(step).toHaveFocus()

    fireEvent.click(step)
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(step).toHaveFocus()
  })
})
