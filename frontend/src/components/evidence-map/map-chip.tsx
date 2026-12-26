"use client"

import { useEffect, useId, useState } from "react"
import { DESKTOP, useMedia } from "./evidence-map-view"
import { NEW_SEEN_KEY } from "./use-evidence-map"

export const CHIP_HINT =
  "Best for complex questions. You'll get your answer first, then the map. Counts toward your daily limit."

export function useMapPlaceholder(on: boolean): string | undefined {
  const isDesktop = useMedia(DESKTOP)
  if (!on) return undefined
  return isDesktop ? "Ask a question to map its evidence..." : "Ask to map the evidence..."
}

function ChipIcon({ on }: { on: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`size-[18px] shrink-0 ${on ? "text-v-violet-300" : "text-v-ink-2"}`}
    >
      <circle cx="5" cy="6" r="2.2" />
      <circle cx="19" cy="6" r="2.2" />
      <circle cx="12" cy="18" r="2.2" />
      <path d="M7.2 6h9.6M6.2 8l4.6 8M17.8 8l-4.6 8" />
    </svg>
  )
}

interface MapChipProps {
  on: boolean
  onChange: (on: boolean) => void
}

export function MapChip({ on, onChange }: MapChipProps) {
  const hintId = useId()
  const [seen, setSeen] = useState(true)
  useEffect(() => {
    try {
      setSeen(window.localStorage.getItem(NEW_SEEN_KEY) === "1")
    } catch {
      setSeen(true)
    }
  }, [])

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 font-v-sans">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-describedby={on ? hintId : undefined}
        onClick={() => onChange(!on)}
        className={`inline-flex h-11 items-center gap-2.5 rounded-full border pl-3.5 pr-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v-violet-300 focus-visible:ring-offset-2 focus-visible:ring-offset-v-ground motion-reduce:transition-none lg:h-10 ${
          on
            ? "border-v-accent-line bg-v-wash text-v-violet-200"
            : "border-v-line-3 bg-v-surface-1 text-v-ink-body hover:border-v-line-hover"
        }`}
      >
        <ChipIcon on={on} />
        Evidence map
        {!seen && (
          <span className="rounded-md border border-v-accent-line-2 px-1.5 text-xs leading-5 text-v-violet-300">New</span>
        )}
        <span
          aria-hidden="true"
          className={`relative h-5 w-9 shrink-0 rounded-full transition-colors motion-reduce:transition-none ${
            on ? "bg-v-violet-400" : "bg-v-line-hover"
          }`}
        >
          <span
            className={`absolute top-0.5 size-4 rounded-full transition-[left] motion-reduce:transition-none ${
              on ? "left-[18px] bg-v-ink-1" : "left-0.5 bg-v-ink-2"
            }`}
          />
        </span>
      </button>
      {on && (
        <p id={hintId} className="text-[13px] leading-snug text-v-ink-3">
          {CHIP_HINT}
        </p>
      )}
    </div>
  )
}
