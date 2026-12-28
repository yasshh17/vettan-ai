import type { ElementType, ReactNode } from "react"
import type { Selection } from "./map-groups"
import { MarkSymbol, StatusPill } from "./status-mark"
import { KIND_LABEL } from "./things-to-know"
import type { EvidenceMap, MapSource, Quote } from "./types"

export function safeUrl(raw: string): URL | null {
  try {
    const url = new URL(raw)
    return url.protocol === "http:" || url.protocol === "https:" ? url : null
  } catch {
    return null
  }
}

const KIND_TAG: Record<NonNullable<MapSource["kind"]>, string> = {
  case_report: "Case report",
  paper: "Paper",
  web_page: "Web page",
}

export const isPaper = (source: MapSource) => source.kind === "case_report" || source.kind === "paper"

function readLabel(source: MapSource): string {
  if (source.read_as === "excerpt") return "Search excerpt only"
  if (source.read_as === "abstract") return "Abstract only"
  return isPaper(source) ? "Full text read" : "Page read"
}

export function SourceHead({ source }: { source: MapSource }) {
  const url = safeUrl(source.url)
  const where = source.published || url?.hostname.replace(/^www\./, "")
  return (
    <div className="[overflow-wrap:anywhere]">
      <p className="text-[13.5px] font-medium leading-snug text-v-ink-2">
        {url ? (
          <a
            href={url.href}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-sm text-v-violet-300 hover:text-v-violet-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v-violet-400"
          >
            {source.title} <span aria-hidden="true">↗</span>
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        ) : (
          source.title
        )}
      </p>
      {where && <p className="mt-0.5 text-[12.5px] leading-snug text-v-ink-3">{where}</p>}
      <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] leading-snug text-v-ink-body">
        {source.kind && (
          <span className="rounded-md border border-v-line-3 px-1.5 text-xs font-medium leading-5">{KIND_TAG[source.kind]}</span>
        )}
        {source.retracted ? (
          <span className="inline-flex items-center gap-1.5">
            <MarkSymbol mark="contradicted" />
            Retracted
          </span>
        ) : (
          <span>{readLabel(source)}</span>
        )}
      </p>
    </div>
  )
}

const NAMED_WORD = /^The source (?:says|limits this to) "([^"]+)"/

function clean(text: string): string {
  let out = text.replace(/\\(?=[\s\p{P}\p{S}]|$)/gu, "")
  if (/^\s*\|.*\|\s*$/.test(out)) {
    out = out
      .split("|")
      .map((cell) => cell.trim())
      .filter(Boolean)
      .join(" · ")
  }
  return out.replace(/\s{2,}/g, " ").trim()
}

function cells(columns: string): string {
  return clean(columns)
    .split("|")
    .map((cell) => cell.trim())
    .filter(Boolean)
    .join(" · ")
}

function Emphasised({ text, word }: { text: string; word?: string }) {
  if (!word) return <>{text}</>
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const forms = word === "may" ? escaped : `${escaped}|${escaped[0].toUpperCase()}${escaped.slice(1)}`
  const parts = text.split(new RegExp(`(?<![\\p{L}\\p{N}])(${forms})(?![\\p{L}\\p{N}])`, "u"))
  return (
    <>
      {parts.map((part, i) =>
        i % 2 ? (
          <strong key={i} className="font-semibold text-v-ink-1 underline decoration-v-violet-300 underline-offset-2">
            {part}
          </strong>
        ) : (
          part
        )
      )}
    </>
  )
}

function Passage({ quote, named }: { quote: Quote; named?: string }) {
  const units = (quote.units?.length ? quote.units : [quote.text])
    .map((text, at) => ({ text: clean(text), at }))
    .filter((unit) => unit.text)
  const support = new Set((quote.support ?? []).filter((at) => units.some((unit) => unit.at === at)))
  const partOnly = support.size > 0 && support.size < units.length
  return (
    <blockquote className={`text-[13.5px] leading-relaxed ${partOnly ? "text-v-ink-3" : "text-v-ink-body"}`}>
      “
      {units.map((unit, i) => (
        <span key={unit.at}>
          {i > 0 && " "}
          {partOnly && support.has(unit.at) ? (
            <mark className="rounded-[3px] bg-v-wash-2 px-0.5 text-v-ink-1 ring-1 ring-v-accent-line-2 [box-decoration-break:clone]">
              <Emphasised text={unit.text} word={named} />
            </mark>
          ) : (
            <Emphasised text={unit.text} word={named} />
          )}
        </span>
      ))}
      ”
    </blockquote>
  )
}

function locator(quote: Quote, source?: MapSource): string {
  if (source?.read_as === "excerpt") return "From the search excerpt"
  return [quote.heading, quote.figure].filter(Boolean).join(" · ")
}

function Quotes({ quotes, sources, named }: { quotes: Quote[]; sources: Map<string, MapSource>; named?: string }) {
  const ids = [...new Set(quotes.map((quote) => quote.source_id))]
  return (
    <ul className="space-y-3">
      {ids.map((id) => {
        const source = sources.get(id)
        return (
          <li key={id} className="rounded-[10px] border border-v-line-2 bg-v-surface-1 px-3 py-2.5">
            {source && <SourceHead source={source} />}
            <ul className={`space-y-3.5 ${source ? "mt-3 border-t border-v-line-2 pt-3" : ""}`}>
              {quotes
                .filter((quote) => quote.source_id === id)
                .map((quote, i) => {
                  const where = locator(quote, source)
                  return (
                    <li key={i}>
                      {where && <p className="mb-1 text-[12.5px] leading-snug text-v-ink-2">{where}</p>}
                      {quote.columns && <p className="mb-1 text-xs text-v-ink-4">{cells(quote.columns)}</p>}
                      <Passage quote={quote} named={named} />
                    </li>
                  )
                })}
            </ul>
          </li>
        )
      })}
    </ul>
  )
}

export const PANEL_TITLE = "text-xl font-bold leading-tight text-v-ink-1 [overflow-wrap:anywhere]"

export function PanelHead({ text, close }: { text: string; close?: ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <p className="flex-1 text-xs font-medium uppercase tracking-[0.08em] text-v-ink-3">{text}</p>
      {close}
    </div>
  )
}

interface EvidencePanelProps {
  map: EvidenceMap
  selection: Exclude<Selection, { kind: "sources" }>
  Title?: ElementType
  close?: ReactNode
}

export function EvidencePanel({ map, selection, Title = "h2", close }: EvidencePanelProps) {
  const sources = new Map(map.sources.map((s) => [s.id, s]))
  const head = (text: string) => <PanelHead text={text} close={close} />
  const reasonClass = "text-[13.5px] leading-normal text-v-ink-2"

  if (selection.kind === "step") {
    const step = map.steps[selection.index]
    if (!step) return null
    const group = map.groups.find((g) => g.id === step.group_id)
    const onScreen = map.groups.flatMap((g) => map.steps.filter((s) => s.group_id === g.id))
    return (
      <div className="space-y-3 font-v-sans">
        {head(`Step ${onScreen.indexOf(step) + 1} of ${onScreen.length}${group ? ` · ${group.title}` : ""}`)}
        <Title className={PANEL_TITLE}>{step.label}</Title>
        <div className="flex flex-col items-start gap-1.5">
          <StatusPill mark={step.status} />
          <p className={reasonClass}>{step.reason}</p>
        </div>
        <Quotes quotes={step.quotes} sources={sources} named={step.reason?.match(NAMED_WORD)?.[1]} />
      </div>
    )
  }

  const thing = map.things_to_know[selection.index]
  if (!thing) return null
  return (
    <div className="space-y-3 font-v-sans">
      {head(`Things to know · ${KIND_LABEL[thing.kind]}`)}
      <Title className={PANEL_TITLE}>{thing.label}</Title>
      {thing.kind === "gap" && (
        <div className="flex flex-col items-start gap-1.5">
          <StatusPill mark="gap" />
          <p className={reasonClass}>No passage in the sources covers this.</p>
        </div>
      )}
      {thing.kind === "caveat" && <Quotes quotes={thing.quotes} sources={sources} />}
      {thing.kind === "dispute" && (
        <>
          <StatusPill mark="conflicting" />
          {(thing.sides ?? []).map((side, i) => (
            <section key={i} className="space-y-2 border-t border-v-line-2 pt-3">
              <h3 className="text-[13px] font-semibold text-v-ink-1">{side.claim}</h3>
              <Quotes quotes={side.quotes} sources={sources} />
            </section>
          ))}
        </>
      )}
    </div>
  )
}
