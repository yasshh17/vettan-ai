import { ChevronRight } from "lucide-react"
import { type Mark, MARK_LABEL, MARK_SHORT, MarkSymbol } from "./status-mark"
import type { EvidenceMap } from "./types"

export type Selection = { kind: "step" | "thing"; index: number } | { kind: "sources" }
export type Layout = "columns" | "outline"

const ROW = {
  columns:
    "min-h-[34px] rounded-lg border border-v-line-2 bg-v-surface-2 px-2.5 py-[7px] text-[13px] leading-4 hover:border-v-line-hover",
  outline:
    "min-h-11 rounded-[10px] border border-transparent py-2.5 pl-8 pr-3 text-sm font-medium leading-5 hover:bg-v-surface-2",
}

interface RowProps {
  layout: Layout
  mark: Mark
  label: string
  spoken: string
  short: string | null
  pressed: boolean
  onClick: (element: HTMLElement) => void
}

export function Row({ layout, mark, label, spoken, short, pressed, onClick }: RowProps) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={`${label}. ${spoken}`}
      onClick={(e) => onClick(e.currentTarget)}
      className={`flex w-full scroll-mb-[62vh] items-center gap-2.5 text-left text-v-ink-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v-violet-400 aria-pressed:border-v-violet-400 aria-pressed:bg-v-wash motion-reduce:transition-none ${ROW[layout]}`}
    >
      <MarkSymbol mark={mark} />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{label}</span>
      {short && (
        <span aria-hidden="true" className="shrink-0 text-xs font-normal text-v-ink-3">
          {short}
        </span>
      )}
    </button>
  )
}

export function OutlineSummary({ title, count, number, tone = "text-v-ink-1" }: {
  title: string
  count: number
  number?: number
  tone?: string
}) {
  return (
    <summary
      className={`flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg px-3 text-[13px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v-violet-400 [&::-webkit-details-marker]:hidden ${tone}`}
    >
      <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none" />
      <h2 className="min-w-0 [overflow-wrap:anywhere]">
        {number !== undefined && <span className="mr-2 font-v-mono text-v-violet-300">{number}</span>}
        <span>{title}</span>
        <span className="ml-2 whitespace-nowrap font-normal text-v-ink-3">· {count}</span>
      </h2>
    </summary>
  )
}

interface MapGroupsProps {
  map: EvidenceMap
  layout: Layout
  selected: Selection | null
  onSelect: (selection: Selection, element: HTMLElement) => void
}

export function MapGroups({ map, layout, selected, onSelect }: MapGroupsProps) {
  const ordered = map.group_order === "ordered"
  const groups = map.groups
    .map((group) => ({
      group,
      steps: map.steps.flatMap((step, index) => (step.group_id === group.id ? [{ step, index }] : [])),
    }))
    .filter(({ steps }) => steps.length > 0)

  const rows = (steps: (typeof groups)[number]["steps"]) => (
    <ul aria-label="Steps" className={layout === "columns" ? "space-y-1.5 px-2 pb-2" : "space-y-1"}>
      {steps.map(({ step, index }) => (
        <li key={step.id}>
          <Row
            layout={layout}
            mark={step.status}
            label={step.label}
            spoken={MARK_LABEL[step.status]}
            short={MARK_SHORT[step.status]}
            pressed={selected?.kind === "step" && selected.index === index}
            onClick={(element) => onSelect({ kind: "step", index }, element)}
          />
        </li>
      ))}
    </ul>
  )

  return (
    <>
      {groups.map(({ group, steps }, n) =>
        layout === "columns" ? (
          <section key={group.id} className="rounded-xl border border-v-line-2 bg-v-surface-1">
            <h2 className="min-h-[30px] px-3 pb-1.5 pt-2 text-[12.5px] font-semibold leading-4 text-v-ink-1 [overflow-wrap:anywhere]">
              {ordered && <span className="mr-2 font-v-mono text-v-violet-300">{n + 1}</span>}
              <span>{group.title}</span>
              <span className="ml-2 whitespace-nowrap font-normal text-v-ink-3">· {steps.length}</span>
            </h2>
            {rows(steps)}
          </section>
        ) : (
          <details key={group.id} open className="group">
            <OutlineSummary title={group.title} count={steps.length} number={ordered ? n + 1 : undefined} />
            {rows(steps)}
          </details>
        )
      )}
    </>
  )
}
