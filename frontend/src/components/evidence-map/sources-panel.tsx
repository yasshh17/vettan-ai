import type { ElementType, ReactNode } from "react"
import { ChevronRight } from "lucide-react"
import { isPaper, PANEL_TITLE, PanelHead, safeUrl, SourceHead } from "./evidence-panel"
import type { EvidenceMap, MapSource } from "./types"

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

function quotedIn(map: EvidenceMap, id: string) {
  const cites = (quotes: { source_id: string }[]) => quotes.some((quote) => quote.source_id === id)
  return {
    steps: map.steps.filter((step) => cites(step.quotes)).length,
    things: map.things_to_know.filter((t) => cites([...t.quotes, ...(t.sides ?? []).flatMap((side) => side.quotes)])).length,
  }
}

function isUsed(map: EvidenceMap, source: MapSource): boolean {
  const { steps, things } = quotedIn(map, source.id)
  return steps + things > 0
}

function usedLine(map: EvidenceMap): string {
  const used = map.sources.filter((s) => isUsed(map, s)).length
  const all = map.sources.length
  return used === all ? (all === 1 ? "1 source used" : `All ${all} sources used`) : `${used} of ${count(all, "source")} used`
}

const READ_GROUPS: [(s: MapSource) => boolean, string, string][] = [
  [(s) => s.read_as === "full_text" && isPaper(s), "paper in full", "papers in full"],
  [(s) => s.read_as === "abstract", "abstract", "abstracts"],
  [(s) => s.read_as === "full_text" && !isPaper(s), "web page", "web pages"],
  [(s) => s.read_as === "excerpt", "search excerpt", "search excerpts"],
]

export function mapSummary(map: EvidenceMap): string {
  const used = map.sources.filter((s) => isUsed(map, s))
  const read = READ_GROUPS.flatMap(([test, one, many]) => {
    const n = used.filter(test).length
    return n ? [count(n, one, many)] : []
  })
  return `${count(map.steps.length, "step")} · ${usedLine(map).replace("All", "all")}${read.length ? `: ${read.join(", ")}` : ""}`
}

function usage(map: EvidenceMap, source: MapSource): string {
  const { steps, things } = quotedIn(map, source.id)
  if (steps + things > 0) {
    const parts = [steps && count(steps, "step"), things && count(things, "thing to know", "things to know")]
    return `Quoted in ${parts.filter(Boolean).join(" and ")}`
  }
  if (source.retracted) return "This paper was retracted, so no step uses it"
  return source.read_as === "excerpt" ? "The page couldn't be read. No step quotes it" : "No step quotes it"
}

function Links({ links }: { links: string[] }) {
  const urls = links.flatMap((link) => safeUrl(link) ?? [])
  if (urls.length < 2) return null
  return (
    <details className="group mt-1">
      <summary className="-ml-1 inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-md px-1 text-[12.5px] font-medium text-v-violet-300 hover:text-v-violet-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v-violet-400 lg:min-h-8 [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden="true" className="size-3.5 transition-transform group-open:rotate-90 motion-reduce:transition-none" />
        Found at {urls.length} links
      </summary>
      <ul className="space-y-2 pb-1 pt-1 text-xs leading-snug [overflow-wrap:anywhere]">
        {urls.map((url) => (
          <li key={url.href}>
            <a
              href={url.href}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-sm text-v-violet-300 hover:text-v-violet-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v-violet-400"
            >
              {url.hostname.replace(/^www\./, "")}
              {url.pathname} <span aria-hidden="true">↗</span>
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          </li>
        ))}
      </ul>
    </details>
  )
}

interface SourcesPanelProps {
  map: EvidenceMap
  Title?: ElementType
  close?: ReactNode
}

export function SourcesPanel({ map, Title = "h2", close }: SourcesPanelProps) {
  const links = map.sources.reduce((n, s) => n + (s.links?.length || 1), 0)
  const sections = [
    { title: "Used", sources: map.sources.filter((s) => isUsed(map, s)) },
    { title: "Not used", sources: map.sources.filter((s) => !isUsed(map, s)) },
  ].filter(({ sources }) => sources.length > 0)

  return (
    <div className="space-y-3 font-v-sans">
      <PanelHead text="Sources" close={close} />
      <Title className={PANEL_TITLE}>{usedLine(map)}</Title>
      {links > map.sources.length && (
        <p className="text-[13.5px] leading-normal text-v-ink-2">
          The search found {links} links. Links to the same paper count as one source.
        </p>
      )}
      {sections.map(({ title, sources }) => (
        <section key={title} className="space-y-2">
          <h3 className="text-[13px] font-semibold text-v-ink-1">{title}</h3>
          <ul aria-label={title} className="space-y-2">
            {sources.map((source) => (
              <li key={source.id} className="rounded-[10px] border border-v-line-2 bg-v-surface-1 px-3 py-2.5">
                <SourceHead source={source} />
                <p className="mt-1.5 text-[12.5px] leading-snug text-v-ink-body">{usage(map, source)}</p>
                {source.kind === "case_report" && (
                  <p className="mt-1.5 text-[12.5px] leading-snug text-v-ink-3">
                    A case report describes individual cases. It can&apos;t show how common something is.
                  </p>
                )}
                <Links links={source.links ?? []} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
