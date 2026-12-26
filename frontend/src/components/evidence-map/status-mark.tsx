import type { StepStatus } from "./types"

export type Mark = StepStatus | "gap"

export const MARK_LABEL: Record<Mark, string> = {
  supported: "Supported",
  partial: "Partially supported",
  contradicted: "Contradicted",
  conflicting: "Conflicting evidence",
  insufficient: "Insufficient evidence",
  gap: "Not described in the sources",
}

export const MARK_SHORT: Record<Mark, string | null> = {
  supported: null,
  partial: "Partial",
  contradicted: "Contradicted",
  conflicting: "Conflicting",
  insufficient: "Insufficient",
  gap: "Not described",
}

export function MarkSymbol({ mark, className = "" }: { mark: Mark; className?: string }) {
  const base = `inline-block shrink-0 box-border ${className}`
  switch (mark) {
    case "supported":
      return <span aria-hidden="true" className={`${base} size-3 rounded-full bg-v-violet-300`} />
    case "partial":
      return (
        <span aria-hidden="true" className={`${base} relative size-3 overflow-hidden rounded-full border-2 border-v-caution`}>
          <span className="absolute inset-y-0 left-0 w-1/2 bg-v-caution" />
        </span>
      )
    case "contradicted":
      return <span aria-hidden="true" className={`${base} h-3 w-[13px] bg-destructive [clip-path:polygon(50%_0,100%_100%,0_100%)]`} />
    case "conflicting":
      return <span aria-hidden="true" className={`${base} m-[1.5px] size-[9px] rotate-45 border-2 border-v-caution`} />
    case "insufficient":
      return <span aria-hidden="true" className={`${base} size-3 rounded-full border-2 border-dotted border-v-ink-2`} />
    case "gap":
      return <span aria-hidden="true" className={`${base} size-3 rounded-[2px] border-2 border-dashed border-v-caution`} />
  }
}

export function StatusMark({ mark, className = "" }: { mark: Mark; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs text-v-ink-2 ${className}`}>
      <MarkSymbol mark={mark} />
      {MARK_LABEL[mark]}
    </span>
  )
}

export function StatusPill({ mark }: { mark: Mark }) {
  return (
    <span className="inline-flex h-7 items-center gap-2 whitespace-nowrap rounded-lg border border-v-line-3 bg-v-surface-1 pl-2 pr-2.5 text-[13px] font-semibold text-v-ink-1">
      <MarkSymbol mark={mark} />
      {MARK_LABEL[mark]}
    </span>
  )
}
