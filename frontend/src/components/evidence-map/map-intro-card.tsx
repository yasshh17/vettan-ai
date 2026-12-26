"use client"

import { useCallback, useEffect, useState } from "react"
import { X } from "lucide-react"
import type { EvidenceMap } from "./types"

export const INTRO_CLOSED_KEY = "evidenceMapIntroClosed"

export function useIntroCard(): [boolean, () => void] {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    try {
      setOpen(window.localStorage.getItem(INTRO_CLOSED_KEY) !== "1")
    } catch {}
  }, [])
  const close = useCallback(() => {
    setOpen(false)
    try {
      window.localStorage.setItem(INTRO_CLOSED_KEY, "1")
    } catch {}
  }, [])
  return [open, close]
}

export function MapPicture({ className }: { className: string }) {
  return (
    <span aria-hidden="true" className="shrink-0 rounded-[10px] border border-v-line-1 bg-v-deep-field px-1.5 py-1">
      <svg viewBox="0 0 200 120" fill="none" className={`text-v-violet-300 ${className}`}>
        <g className="text-v-line-hover">
          <path stroke="currentColor" strokeWidth="1.5" d="M30 30H86M106 30H160M96 40V74M106 84H160" />
          <path fill="currentColor" d="M86 26l6 4-6 4zM160 26l6 4-6 4zM92 74l4 6 4-6zM160 80l6 4-6 4z" />
        </g>
        <g fill="currentColor">
          <circle cx="22" cy="30" r="7" />
          <circle cx="96" cy="30" r="7" />
          <circle cx="174" cy="30" r="7" />
        </g>
        <circle cx="96" cy="84" r="7" stroke="currentColor" strokeWidth="1.75" strokeDasharray="3 3" />
        <path className="text-v-ink-4" stroke="currentColor" strokeWidth="1.75" d="M167 77h14v14h-14z" />
      </svg>
    </span>
  )
}

const FOCUS =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v-violet-300 focus-visible:ring-offset-2 focus-visible:ring-offset-v-ground"

interface MapIntroCardProps {
  onExample: (map: EvidenceMap, trigger: HTMLElement) => void
  onClose: () => void
}

export function MapIntroCard({ onExample, onClose }: MapIntroCardProps) {
  const [failed, setFailed] = useState(false)

  const openExample = async (trigger: HTMLElement) => {
    try {
      const { default: example } = await import("@/content/evidence-map-example.json")
      // The person may have opened a chat or asked something while it loaded.
      if (!trigger.isConnected) return
      setFailed(false)
      onExample(example as unknown as EvidenceMap, trigger)
    } catch {
      setFailed(true)
    }
  }

  return (
    <section
      aria-label="About evidence maps"
      className="flex flex-wrap items-start gap-x-3 gap-y-2.5 rounded-[14px] border border-v-line-2 bg-v-surface-1 p-3 font-v-sans sm:flex-nowrap sm:items-center sm:gap-x-4"
    >
      <MapPicture className="h-[38px] w-16 sm:h-[53px] sm:w-[88px]" />
      <p
        aria-live="polite"
        className="min-w-0 flex-1 basis-[calc(100%-6rem)] text-[13.5px] leading-[1.45] text-v-ink-body sm:basis-0 sm:text-sm sm:leading-[1.55]"
      >
        {failed
          ? "Couldn't open the example. Check your connection and try again."
          : "See which source passage backs each step of an answer, and where the sources fall short."}
      </p>
      <button
        type="button"
        onClick={(e) => openExample(e.currentTarget)}
        className={`inline-flex h-11 shrink-0 items-center rounded-[10px] border border-v-line-3 bg-v-surface-2 px-3.5 text-sm font-medium text-v-ink-body transition-colors hover:border-v-line-hover motion-reduce:transition-none lg:h-10 ${FOCUS}`}
      >
        Try an example
      </button>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close evidence map intro"
        className={`ml-auto inline-flex size-11 shrink-0 items-center justify-center rounded-[10px] text-v-ink-3 hover:bg-v-surface-2 hover:text-v-ink-1 lg:size-10 ${FOCUS}`}
      >
        <X aria-hidden="true" className="size-4" />
      </button>
    </section>
  )
}
