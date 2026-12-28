import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { EvidenceMapView } from "@/components/evidence-map/evidence-map-view"
import type { EvidenceMap, MapSource, Quote } from "@/components/evidence-map/types"
import exampleJson from "@/content/evidence-map-example.json"
import ragJson from "../fixtures/evidence-map/rag.json"

const example = exampleJson as unknown as EvidenceMap
const rag = ragJson as unknown as EvidenceMap

function setScreen(desktop: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: desktop && query.includes("min-width"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia
}

const source = (id: string, more: Partial<MapSource> = {}): MapSource => ({
  id,
  url: `https://example.com/${id}`,
  title: `Source ${id}`,
  read_as: "full_text",
  ...more,
})

const quote = (source_id: string, text = "The source says so.", more: Partial<Quote> = {}): Quote => ({ source_id, text, ...more })

const mapWith = (sources: MapSource[], quotes: Quote[], more: Partial<EvidenceMap> = {}): EvidenceMap => ({
  title: "A map",
  group_order: "unordered",
  groups: [{ id: "G1", title: "Group" }],
  steps: [{ id: "S1", group_id: "G1", label: "The only step", status: "supported", reason: "Stated.", quotes }],
  things_to_know: [],
  sources,
  ...more,
})

const onClose = vi.fn()
const show = (map: EvidenceMap) => render(<EvidenceMapView map={map} onClose={onClose} />)
const sourcesButton = () => screen.getByRole("button", { name: /^Sources/ })
function openSources(map: EvidenceMap) {
  show(map)
  fireEvent.click(sourcesButton())
  return screen.getByRole("complementary", { name: "Sources" })
}
function openStep(map: EvidenceMap, name = /^The only step/) {
  show(map)
  fireEvent.click(screen.getByRole("button", { name }))
  return screen.getByRole("complementary", { name: "Evidence" })
}

beforeEach(() => {
  setScreen(true)
  onClose.mockReset()
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(cleanup)

describe("Sources panel", () => {
  it("lists the used source apart from the ones no step quotes", () => {
    const panel = openSources(example)
    expect(within(panel).getByRole("heading", { level: 2, name: "1 of 3 sources used" })).toBeInTheDocument()
    const used = within(panel).getByRole("list", { name: "Used" })
    expect(within(used).getByText("Case report")).toBeInTheDocument()
    expect(within(used).getByText("Full text read")).toBeInTheDocument()
    expect(within(used).getByText("Quoted in 6 steps and 2 things to know")).toBeInTheDocument()
    expect(within(used).getByText(/can't show how common something is/)).toBeInTheDocument()

    const unused = within(panel).getByRole("list", { name: "Not used" })
    expect(within(unused).getAllByText("Web page")).toHaveLength(2)
    expect(within(unused).getByText("Page read")).toBeInTheDocument()
    expect(within(unused).getByText("No step quotes it")).toBeInTheDocument()
    expect(within(unused).getByText("The page couldn't be read. No step quotes it")).toBeInTheDocument()
  })

  it("counts one paper found at several links once, and lists the links", () => {
    const panel = openSources(example)
    expect(within(panel).getByText("The search found 5 links. Links to the same paper count as one source.")).toBeInTheDocument()
    const details = within(panel).getByText("Found at 3 links").closest("details")!
    expect(details).not.toHaveAttribute("open")
    expect([...details.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(example.sources[0].links)
  })

  it("leaves out Not used, and the line about links, when neither applies", () => {
    const panel = openSources(mapWith([source("A"), source("B")], [quote("A"), quote("B")]))
    expect(within(panel).getByRole("heading", { level: 2, name: "All 2 sources used" })).toBeInTheDocument()
    expect(within(panel).queryByRole("list", { name: "Not used" })).toBeNull()
    expect(within(panel).queryByText(/The search found/)).toBeNull()
    expect(within(panel).queryByText(/Found at/)).toBeNull()
  })

  it("counts a source quoted only in one side of a dispute as used", () => {
    const dispute = { label: "They differ", kind: "dispute" as const, quotes: [], sides: [{ claim: "Yes", quotes: [quote("B")] }] }
    const panel = openSources(mapWith([source("A"), source("B")], [quote("A")], { things_to_know: [dispute] }))
    expect(within(panel).getByText("Quoted in 1 thing to know")).toBeInTheDocument()
  })

  it("says a retracted paper was retracted, not that it was read", () => {
    const panel = openSources(mapWith([source("A"), source("B", { kind: "paper", retracted: true })], [quote("A")]))
    const unused = within(panel).getByRole("list", { name: "Not used" })
    expect(within(unused).getByText("Retracted")).toBeInTheDocument()
    expect(within(unused).getByText("This paper was retracted, so no step uses it")).toBeInTheDocument()
    expect(within(unused).queryByText("Full text read")).toBeNull()
  })

  it("adds no tag to a source from a map built before tags existed", () => {
    const panel = openSources(rag)
    expect(within(panel).queryByText(/^(Web page|Paper|Case report)$/)).toBeNull()
    expect(within(panel).getAllByText("Page read").length).toBeGreaterThan(0)
  })

  it("never links to anything but http and https", () => {
    const links = ["javascript:alert(1)", "https://example.com/a", "https://example.com/b"]
    const panel = openSources(mapWith([source("A", { url: "javascript:alert(1)", links })], [quote("A")]))
    expect(within(panel).getByText("Found at 2 links")).toBeInTheDocument()
    expect(document.querySelector('a[href^="javascript"]')).toBeNull()
  })
})

describe("Sources button", () => {
  it("opens and closes the panel and shows whether it's open", () => {
    openSources(example)
    expect(sourcesButton()).toHaveAttribute("aria-pressed", "true")
    fireEvent.click(sourcesButton())
    expect(sourcesButton()).toHaveAttribute("aria-pressed", "false")
    expect(screen.queryByRole("complementary", { name: "Sources" })).toBeNull()
  })

  it("Esc closes the panel, returns focus to the button and leaves the map open", () => {
    openSources(example)
    fireEvent.keyDown(window, { key: "Escape" })
    expect(sourcesButton()).toHaveFocus()
    expect(onClose).not.toHaveBeenCalled()
  })

  it("gives way to a step's evidence when a step is picked", () => {
    openSources(example)
    fireEvent.click(screen.getByRole("button", { name: /^Surgery involved ligation/ }))
    expect(screen.getByRole("complementary", { name: "Evidence" })).toBeInTheDocument()
    expect(sourcesButton()).toHaveAttribute("aria-pressed", "false")
  })

  it("opens a bottom sheet on a phone and gets focus back when it closes", async () => {
    setScreen(false)
    show(example)
    fireEvent.click(sourcesButton())
    const sheet = screen.getByRole("dialog", { name: "1 of 3 sources used" })
    for (const summary of sheet.querySelectorAll("summary")) expect(summary.className).toContain("min-h-11")
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(sourcesButton()).toHaveFocus()
  })
})

describe("the line under the title", () => {
  it.each([
    [example, "6 steps · 1 of 3 sources used: 1 paper in full"],
    [mapWith([source("A", { read_as: "abstract" }), source("B"), source("C")], [quote("A"), quote("B"), quote("C")]),
      "1 step · all 3 sources used: 1 abstract, 2 web pages"],
    [mapWith([source("A")], [quote("A")]), "1 step · 1 source used: 1 web page"],
    [mapWith([source("A")], []), "1 step · 0 of 1 source used"],
  ])("counts only sources the map quotes", (map, line) => {
    show(map as EvidenceMap)
    expect(screen.getByText(line as string)).toBeInTheDocument()
  })
})

describe("step evidence", () => {
  it("shows one card per source, with each quote's section and figure above it", () => {
    const panel = openStep(
      mapWith([source("A", { kind: "case_report" }), source("B")], [
        quote("A", "Vessels were ligated.", { heading: "Case presentation", figure: "Figure 3B" }),
        quote("B", "Other text."),
        quote("A", "Isolated and ligated.", { heading: "Figure 3 caption" }),
      ])
    )
    expect(within(panel).getAllByRole("link", { name: /Source A/ })).toHaveLength(1)
    expect(within(panel).getByText("Case presentation · Figure 3B")).toBeInTheDocument()
    expect([...panel.querySelectorAll("blockquote")].map((q) => q.textContent)).toEqual([
      "“Vessels were ligated.”", "“Isolated and ligated.”", "“Other text.”",
    ])
  })

  it("doesn't name a section for a quote that came from a search excerpt", () => {
    const panel = openStep(mapWith([source("A", { read_as: "excerpt" })], [quote("A", "Some text.", { heading: "Guessed heading" })]))
    expect(within(panel).getByText("From the search excerpt")).toBeInTheDocument()
    expect(within(panel).queryByText("Guessed heading")).toBeNull()
  })

  it("still shows a quote whose source is missing from the map", () => {
    const panel = openStep(mapWith([], [quote("gone", "Orphan text.")]))
    expect(within(panel).getByText("Orphan text.")).toBeInTheDocument()
  })
})
