"use client"

import { type ElementType, type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react"
import * as DialogPrimitive from "@radix-ui/react-dialog"
import { ChevronLeft, List, X } from "lucide-react"
import { Dialog, DialogPortal, DialogTitle } from "@/components/ui/dialog"
import { EvidencePanel } from "./evidence-panel"
import { MapGroups, type Selection } from "./map-groups"
import { mapSummary, SourcesPanel } from "./sources-panel"
import { type Mark, MARK_LABEL, MarkSymbol } from "./status-mark"
import { ThingsToKnow } from "./things-to-know"
import type { EvidenceMap } from "./types"

export const DESKTOP = "(min-width: 1024px)"

export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const media = window.matchMedia?.(query)
      media?.addEventListener("change", onChange)
      return () => media?.removeEventListener("change", onChange)
    },
    () => window.matchMedia?.(query).matches ?? false,
    () => false
  )
}

const MARK_ORDER: Mark[] = ["supported", "partial", "contradicted", "conflicting", "insufficient", "gap"]

function keyMarks(map: EvidenceMap): Mark[] {
  const used = new Set<Mark>(["supported", ...map.steps.map((s) => s.status)])
  for (const t of map.things_to_know) {
    if (t.kind === "dispute") used.add("conflicting")
    if (t.kind === "gap") used.add("gap")
  }
  return MARK_ORDER.filter((m) => used.has(m))
}

interface EvidenceMapViewProps {
  map: EvidenceMap
  onClose: () => void
  className?: string
  example?: boolean
}

export function EvidenceMapView({ map, onClose, className = "", example = false }: EvidenceMapViewProps) {
  const isDesktop = useMedia(DESKTOP)
  const reduceMotion = useMedia("(prefers-reduced-motion: reduce)")
  const [selected, setSelected] = useState<Selection | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  const pickedRef = useRef<HTMLElement | null>(null)
  const sheetOpen = !isDesktop && selected !== null
  const sheetOpenRef = useRef(sheetOpen)
  sheetOpenRef.current = sheetOpen
  const panelOpenRef = useRef(false)
  panelOpenRef.current = isDesktop && selected !== null

  useEffect(() => headingRef.current?.focus(), [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || sheetOpenRef.current) return
      if (panelOpenRef.current) closePanelRef.current()
      else onClose()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [onClose])

  const select = (selection: Selection, element: HTMLElement) => {
    setSelected(selection)
    pickedRef.current = element
    if (panelRef.current) panelRef.current.scrollTop = 0
    if (!isDesktop && selection.kind !== "sources") {
      requestAnimationFrame(() =>
        element.scrollIntoView({ block: "nearest", behavior: reduceMotion ? "auto" : "smooth" })
      )
    }
  }

  const closePanel = () => {
    setSelected(null)
    pickedRef.current?.focus()
  }
  const sourcesOpen = selected?.kind === "sources"
  const closePanelRef = useRef(closePanel)
  closePanelRef.current = closePanel

  const panel = (close: ReactNode, Title?: ElementType) => {
    if (!selected) return null
    if (selected.kind === "sources") return <SourcesPanel map={map} Title={Title} close={close} />
    return <EvidencePanel map={map} selection={selected} Title={Title} close={close} />
  }

  return (
    <div
      role="region"
      aria-labelledby="evidence-map-title"
      className={`fixed inset-0 z-[60] flex flex-col lg:z-40 bg-v-ground font-v-sans ${className}`}
    >
      <header className="border-b border-v-line-1 px-4 pb-3 pt-3 lg:border-b-0 lg:px-4 lg:pb-2.5 lg:pt-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-11 shrink-0 items-center gap-2 rounded-lg border border-v-line-3 bg-v-surface-2 px-3 text-[13.5px] font-medium text-v-ink-1 hover:border-v-line-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v-violet-400 lg:h-9"
          >
            <ChevronLeft aria-hidden="true" className="size-4 text-v-violet-300" />
            {example ? "Back" : "Back to answer"}
          </button>
          {example && (
            <span className="ml-auto shrink-0 rounded-md border border-v-accent-line-2 px-1.5 text-xs font-medium leading-5 text-v-violet-300 lg:order-1 lg:ml-0">
              Example
            </span>
          )}
          <button
            type="button"
            aria-pressed={sourcesOpen}
            onClick={(e) => (sourcesOpen ? closePanel() : select({ kind: "sources" }, e.currentTarget))}
            className={`inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg border border-v-line-3 bg-v-surface-2 px-3 text-[13.5px] font-medium text-v-ink-1 hover:border-v-line-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v-violet-400 aria-pressed:border-v-violet-400 aria-pressed:bg-v-wash lg:order-2 lg:ml-auto lg:min-h-9 ${example ? "" : "ml-auto"}`}
          >
            <List aria-hidden="true" className="size-4 text-v-violet-300" />
            Sources
            <span className="font-normal text-v-ink-2">{map.sources.length}</span>
          </button>
          <h1
            id="evidence-map-title"
            ref={headingRef}
            tabIndex={-1}
            aria-describedby={example ? "evidence-map-credit" : undefined}
            className={`min-w-0 basis-full text-lg font-semibold leading-tight text-v-ink-1 outline-none [overflow-wrap:anywhere] lg:basis-auto lg:text-xl ${example ? "" : "lg:flex-1"}`}
          >
            {map.title || "Evidence map"}
          </h1>
        </div>
        {example && (
          <p id="evidence-map-credit" className="mt-1.5 text-[13px] leading-normal text-v-ink-body">
            A published case report, not one of your answers. Text from Kang et al., Frontiers in Veterinary Science
            (2024),{" "}
            <a
              href="https://creativecommons.org/licenses/by/4.0/"
              target="_blank"
              rel="noopener noreferrer"
              className="whitespace-nowrap rounded-sm text-v-violet-300 hover:text-v-violet-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v-violet-400"
            >
              CC BY 4.0
            </a>
            .
          </p>
        )}
        <p className={`${example ? "mt-0.5" : "mt-1.5"} text-[13px] text-v-ink-3`}>{mapSummary(map)}</p>
      </header>

      <div className="flex min-h-0 flex-1">
        <div className={`min-w-0 flex-1 overflow-auto px-2 py-2 lg:px-4 lg:py-1 ${sheetOpen ? "pb-[62vh]" : ""}`}>
          <div
            className={
              isDesktop
                ? "gap-5 [columns:3_14rem] [&>*]:mb-5 [&>*]:break-inside-avoid"
                : "space-y-1"
            }
          >
            <MapGroups map={map} layout={isDesktop ? "columns" : "outline"} selected={selected} onSelect={select} />
            <ThingsToKnow
              things={map.things_to_know}
              layout={isDesktop ? "columns" : "outline"}
              selected={selected}
              onSelect={select}
            />
            <details open className="rounded-xl border border-v-line-2 bg-v-surface-1 px-3 pb-2.5 pt-1.5 max-lg:mx-2 max-lg:mt-4">
              <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-lg text-[12.5px] font-semibold text-v-ink-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v-violet-400 lg:min-h-7 [&::-webkit-details-marker]:hidden">
                <h2 className="inline">Key</h2>
                <span className="font-normal text-v-ink-2">· symbols on this map</span>
              </summary>
              <ul className="mt-1.5 space-y-1 text-xs text-v-ink-2">
                {keyMarks(map).map((mark) => (
                  <li key={mark} className="flex min-h-[18px] items-center gap-2">
                    <span className="flex w-5 justify-center">
                      <MarkSymbol mark={mark} />
                    </span>
                    {MARK_LABEL[mark]}
                  </li>
                ))}
              </ul>
            </details>
          </div>
          <p className="mx-2 mt-4 max-w-2xl text-xs leading-relaxed text-v-ink-4 lg:mx-0">
            Each step is checked against the text of its sources. A map shows what the sources say. It isn&apos;t
            advice for a specific situation.
          </p>
        </div>

        {isDesktop && (
          <aside
            ref={panelRef}
            aria-label={sourcesOpen ? "Sources" : "Evidence"}
            className="w-80 shrink-0 overflow-y-auto border-l border-v-line-2 bg-v-panel px-5 py-4"
          >
            {selected ? (
              panel(
                <button
                  type="button"
                  onClick={closePanel}
                  aria-label={sourcesOpen ? "Close sources" : "Close evidence"}
                  className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-v-ink-3 hover:bg-v-surface-2 hover:text-v-ink-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v-violet-400"
                >
                  <X aria-hidden="true" className="size-4" />
                </button>
              )
            ) : (
              <p className="text-[13px] leading-relaxed text-v-ink-3">
                Pick a step to see the source passages behind it.
              </p>
            )}
          </aside>
        )}
      </div>

      {!isDesktop && (
        <Dialog modal={false} open={sheetOpen} onOpenChange={(open) => !open && setSelected(null)}>
          <DialogPortal>
            <DialogPrimitive.Content
              aria-describedby={undefined}
              onInteractOutside={(e) => e.preventDefault()}
              onCloseAutoFocus={(e) => {
                e.preventDefault()
                pickedRef.current?.focus()
              }}
              className="fixed inset-x-0 bottom-0 z-[70] max-h-[60vh] overflow-y-auto rounded-t-v-panel border-t border-v-line-3 bg-v-sheet px-4 pb-6 pt-2 shadow-v-panel outline-none data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom motion-reduce:animate-none"
            >
              <span aria-hidden="true" className="mx-auto mb-2 block h-1 w-9 rounded-full bg-v-line-hover" />
              {panel(
                <DialogPrimitive.Close className="-mr-2 inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-v-ink-3 hover:text-v-ink-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v-violet-400">
                  <X aria-hidden="true" className="size-4" />
                  <span className="sr-only">Close</span>
                </DialogPrimitive.Close>,
                DialogTitle
              )}
            </DialogPrimitive.Content>
          </DialogPortal>
        </Dialog>
      )}
    </div>
  )
}
