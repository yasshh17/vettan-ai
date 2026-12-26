"use client"

import { type Ref, useEffect, useId, useState } from "react"
import { DESKTOP, useMedia } from "./evidence-map-view"
import { MapPicture } from "./map-intro-card"
import { NEW_SEEN_KEY } from "./use-evidence-map"

export const CHIP_HINT = "You'll get your answer first, then the map. Uses 1 extra run."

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
  explain: boolean
  ref?: Ref<HTMLButtonElement>
}

export function MapChip({ on, onChange, explain, ref }: MapChipProps) {
  const hintId = useId()
  const [explaining, setExplaining] = useState(false)
  const showExplainer = explaining && explain && !on
  const [seen, setSeen] = useState(true)
  useEffect(() => {
    try {
      setSeen(window.localStorage.getItem(NEW_SEEN_KEY) === "1")
    } catch {
      setSeen(true)
    }
  }, [])
  useEffect(() => {
    if (!showExplainer) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExplaining(false)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [showExplainer])

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 font-v-sans">
      <div
        className="relative"
        onPointerEnter={(e) => explain && e.pointerType !== "touch" && setExplaining(true)}
        onPointerLeave={(e) => !e.currentTarget.querySelector(":focus-visible") && setExplaining(false)}
      >
        <button
          ref={ref}
          type="button"
          role="switch"
          aria-checked={on}
          aria-describedby={on || showExplainer ? hintId : undefined}
          onClick={() => {
            setExplaining(false)
            onChange(!on)
          }}
          onFocus={(e) => explain && e.currentTarget.matches(":focus-visible") && setExplaining(true)}
          onBlur={() => setExplaining(false)}
          className={`inline-flex h-11 items-center gap-2 rounded-full border pl-3 pr-3.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v-violet-300 focus-visible:ring-offset-2 focus-visible:ring-offset-v-ground motion-reduce:transition-none lg:h-10 ${
            on
              ? "border-v-accent-line bg-v-wash text-v-violet-200"
              : "border-v-line-3 bg-v-surface-1 text-v-ink-body hover:border-v-line-hover hover:bg-v-surface-2"
          }`}
        >
          <ChipIcon on={on} />
          Evidence map
          {!seen && (
            <span className="rounded-md border border-v-accent-line-2 px-1.5 py-px text-xs leading-[1.4] text-v-violet-300">New</span>
          )}
          <span
            aria-hidden="true"
            className={`relative ml-1 h-[18px] w-[30px] shrink-0 rounded-full transition-colors motion-reduce:transition-none ${
              on ? "bg-v-violet-400" : "bg-white/[0.16]"
            }`}
          >
            <span
              className={`absolute top-0.5 size-3.5 rounded-full transition-[left] motion-reduce:transition-none ${
                on ? "left-3.5 bg-v-ink-1" : "left-0.5 bg-v-ink-2"
              }`}
            />
          </span>
        </button>
        {showExplainer && (
          <div id={hintId} role="tooltip" className="absolute left-0 top-full z-10 w-[380px] max-w-[calc(100vw-2rem)] pt-3">
            <div className="rounded-[14px] border border-v-line-2 bg-v-sheet p-4 shadow-[0_12px_32px_rgb(0_0_0/0.35)]">
              <div className="flex items-start gap-3.5">
                <MapPicture className="h-[58px] w-24" />
                <div>
                  <p className="mb-1.5 text-[15px] font-semibold text-v-ink-1">Map the evidence</p>
                  <p className="mb-2.5 text-[13.5px] leading-normal text-v-ink-2">
                    After the answer, Vettan builds a map of it. Each step links to the source passages behind it, marked by
                    how well they back it, with what the sources leave out.
                  </p>
                </div>
              </div>
              <p className="text-[13.5px] text-v-ink-3">Switch on to map your next answer. {CHIP_HINT}</p>
            </div>
          </div>
        )}
      </div>
      {on && (
        <p id={hintId} className="text-[13.5px] leading-snug text-v-ink-3">
          {CHIP_HINT}
        </p>
      )}
    </div>
  )
}
