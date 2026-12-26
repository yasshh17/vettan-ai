import type { ElementType, ReactNode } from "react"
import type { Selection } from "./map-groups"
import { StatusPill } from "./status-mark"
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

const READ_NOTE: Record<MapSource["read_as"], string | null> = {
  full_text: null,
  abstract: "Abstract only",
  excerpt: "Read from the search excerpt only",
}

function SourceLine({ source }: { source?: MapSource }) {
  if (!source) return null
  const url = safeUrl(source.url)
  const note = READ_NOTE[source.read_as]
  const where = [url?.hostname.replace(/^www\./, ""), note].filter(Boolean).join(" · ")
  return (
    <div className="mt-1.5 space-y-0.5 text-xs leading-snug">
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
        <p className="text-v-ink-2">{source.title}</p>
      )}
      {where && <p className="text-v-ink-4">{where}</p>}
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

function Quotes({ quotes, sources, named }: { quotes: Quote[]; sources: Map<string, MapSource>; named?: string }) {
  return (
    <ul className="space-y-3">
      {quotes.map((quote, i) => (
        <li key={i}>
          <figure>
            {quote.heading && <p className="mb-1 text-xs text-v-ink-4">{quote.heading}</p>}
            {quote.columns && <p className="mb-1 text-xs text-v-ink-4">{cells(quote.columns)}</p>}
            <div className="rounded-[10px] border border-v-line-2 bg-v-surface-1 px-3 py-2.5">
              <Passage quote={quote} named={named} />
              <figcaption>
                <SourceLine source={sources.get(quote.source_id)} />
              </figcaption>
            </div>
          </figure>
        </li>
      ))}
    </ul>
  )
}

interface EvidencePanelProps {
  map: EvidenceMap
  selection: Selection
  Title?: ElementType
  close?: ReactNode
}

export function EvidencePanel({ map, selection, Title = "h2", close }: EvidencePanelProps) {
  const sources = new Map(map.sources.map((s) => [s.id, s]))
  const head = (text: string) => (
    <div className="flex items-center gap-2">
      <p className="flex-1 text-xs font-medium uppercase tracking-[0.08em] text-v-ink-3">{text}</p>
      {close}
    </div>
  )
  const titleClass = "text-xl font-bold leading-tight text-v-ink-1 [overflow-wrap:anywhere]"
  const reasonClass = "text-[13.5px] leading-normal text-v-ink-2"

  if (selection.kind === "step") {
    const step = map.steps[selection.index]
    if (!step) return null
    const group = map.groups.find((g) => g.id === step.group_id)
    const onScreen = map.groups.flatMap((g) => map.steps.filter((s) => s.group_id === g.id))
    return (
      <div className="space-y-3 font-v-sans">
        {head(`Step ${onScreen.indexOf(step) + 1} of ${onScreen.length}${group ? ` · ${group.title}` : ""}`)}
        <Title className={titleClass}>{step.label}</Title>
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
      <Title className={titleClass}>{thing.label}</Title>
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
