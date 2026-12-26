import { type Layout, OutlineSummary, Row, type Selection } from "./map-groups"
import type { Mark } from "./status-mark"
import type { ThingToKnow } from "./types"

export const KIND_LABEL: Record<ThingToKnow["kind"], string> = {
  caveat: "Caveat",
  dispute: "Sources disagree",
  gap: "Not described in the sources",
}

const KIND: Record<ThingToKnow["kind"], { mark: Mark; short: string | null }> = {
  caveat: { mark: "supported", short: null },
  dispute: { mark: "conflicting", short: "Disputed" },
  gap: { mark: "gap", short: "Not described" },
}

interface ThingsToKnowProps {
  things: ThingToKnow[]
  layout: Layout
  selected: Selection | null
  onSelect: (selection: Selection, element: HTMLElement) => void
}

export function ThingsToKnow({ things, layout, selected, onSelect }: ThingsToKnowProps) {
  if (things.length === 0) return null
  const rows = (
    <ul aria-label="Things to know" className={layout === "columns" ? "space-y-1.5 px-2 pb-2" : "space-y-1"}>
      {things.map((thing, index) => (
        <li key={index}>
          <Row
            layout={layout}
            mark={KIND[thing.kind].mark}
            label={thing.label}
            spoken={KIND_LABEL[thing.kind]}
            short={KIND[thing.kind].short}
            pressed={selected?.kind === "thing" && selected.index === index}
            onClick={(element) => onSelect({ kind: "thing", index }, element)}
          />
        </li>
      ))}
    </ul>
  )

  if (layout === "outline") {
    return (
      <details open className="group">
        <OutlineSummary title="Things to know" count={things.length} tone="text-v-caution" />
        {rows}
      </details>
    )
  }
  return (
    <details open className="group rounded-xl border border-v-caution/45 bg-v-surface-1">
      <summary className="flex min-h-[30px] cursor-pointer list-none items-baseline gap-x-2 rounded-xl px-3 pb-1.5 pt-2 text-[12.5px] font-semibold leading-4 text-v-caution focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v-violet-400 [&::-webkit-details-marker]:hidden">
        <h2 className="inline">Things to know</h2>
        <span className="whitespace-nowrap font-normal text-v-ink-3">· {things.length}</span>
      </summary>
      {rows}
    </details>
  )
}
