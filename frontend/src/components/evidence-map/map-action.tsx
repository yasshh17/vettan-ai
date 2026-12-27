"use client"

import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { CircleAlert, Loader2 } from "lucide-react"
import { MapIcon } from "./map-icon"
import type { EvidenceMap, EvidenceMapState } from "./types"
import { type Phase, useEvidenceMap } from "./use-evidence-map"

interface MapActionProps {
  sessionId: string | null
  messageId: string
  state?: EvidenceMapState
  onOpen: (map: EvidenceMap, trigger: HTMLElement | null) => void
  autoStart?: boolean
  cached?: boolean
}

const autoStarted = new Set<string>()

const CANT_MAP: Record<"no_sources" | "not_saved", string> = {
  no_sources: "This answer has no saved sources, so it can't be mapped.",
  not_saved: "This answer wasn't saved, so it can't be mapped.",
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const BUTTON =
  "inline-flex h-11 items-center gap-2 rounded-lg border border-v-line-3 bg-v-surface-2 px-3 font-v-sans text-[13.5px] font-medium lg:h-9 text-v-ink-1 transition-colors hover:border-v-line-hover hover:bg-v-surface-2 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v-violet-400 focus-visible:ring-offset-2 focus-visible:ring-offset-v-ground motion-reduce:transition-none"

const PILL =
  "mb-2 inline-flex h-11 items-center gap-2 rounded-full border border-v-line-3 bg-v-sheet px-4 font-v-sans text-[13.5px] font-medium text-v-ink-1 shadow-lg lg:h-9 hover:border-v-line-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v-violet-400 focus-visible:ring-offset-2 focus-visible:ring-offset-v-ground"

const RETRY: Phase[] = ["failed", "busy", "offline"]

export function MapAction({ sessionId, messageId, state, onOpen, autoStart = false, cached = false }: MapActionProps) {
  if (autoStart && state && !state.available && (state.reason === "no_sources" || state.reason === "not_saved")) {
    const line =
      state.reason === "not_saved" && cached
        ? "This answer came from an earlier chat. Open it from History to map it."
        : CANT_MAP[state.reason]
    return <p className="font-v-sans text-[13.5px] leading-snug text-v-ink-2">{line}</p>
  }
  if (!state?.available || !sessionId || !UUID.test(sessionId) || !UUID.test(messageId)) return null
  return <MapControl sessionId={sessionId} messageId={messageId} state={state} onOpen={onOpen} autoStart={autoStart} />
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`

function mapCounts(map: EvidenceMap | null, saved: EvidenceMapState["counts"]): string | null {
  const counts = map
    ? { steps: map.steps.length, gaps: map.things_to_know.filter((t) => t.kind === "gap").length }
    : saved
  if (!counts) return null
  return [plural(counts.steps, "step"), ...(counts.gaps ? [plural(counts.gaps, "gap")] : [])].join(" · ")
}

function signInHref(): string {
  if (typeof window === "undefined") return "/sign-in"
  return `/sign-in?next=${encodeURIComponent(window.location.pathname + window.location.search)}`
}

function MapControl({
  sessionId,
  messageId,
  state,
  onOpen,
  autoStart,
}: MapActionProps & { sessionId: string; state: EvidenceMapState }) {
  const { view, start, load } = useEvidenceMap(sessionId, messageId, state)
  const [opening, setOpening] = useState(false)
  const [href, setHref] = useState("/sign-in")
  useEffect(() => setHref(signInHref()), [view.phase])
  const root = useRef<HTMLDivElement>(null)
  const statusRef = useRef<HTMLParagraphElement>(null)
  const keepFocus = useRef(false)
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  const [inView, setInView] = useState(false)
  const [noticeDone, setNoticeDone] = useState(false)

  useEffect(() => {
    if (autoStart) setSlot(document.getElementById("map-notice"))
  }, [autoStart])

  useEffect(() => {
    const box = root.current
    if (!slot || !box || typeof IntersectionObserver === "undefined") return
    const watcher = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting), {
      rootMargin: "0px 0px -160px 0px",
    })
    watcher.observe(box)
    return () => watcher.disconnect()
  }, [slot])

  useEffect(() => {
    const box = root.current
    if (!keepFocus.current || !box) return
    const active = document.activeElement
    const lost = !active || active === document.body || !active.isConnected
    const parked = active?.getAttribute("role") === "status" && box.contains(active)
    if (!lost && !parked) {
      if (!box.contains(active)) keepFocus.current = false
      return
    }
    const target = box.querySelector<HTMLElement>("button:not(:disabled), a") ?? box.querySelector<HTMLElement>("[role=status]")
    if (target && target !== active) target.focus()
  }, [view.phase])

  useEffect(() => {
    if (!autoStart || autoStarted.has(messageId) || view.phase !== "idle") return
    autoStarted.add(messageId)
    start()
  }, [autoStart, messageId, view.phase, start])

  const run = () => {
    keepFocus.current = true
    start()
  }

  const open = async (trigger: HTMLElement | null) => {
    setOpening(true)
    const map = await load()
    setOpening(false)
    if (map) onOpen(map, trigger)
  }

  const { phase, message } = view
  const building = phase === "checking" || phase === "building"
  const counts = phase === "ready" ? mapCounts(view.map, state.counts) : null

  const seeWhy = () => {
    setNoticeDone(true)
    statusRef.current?.scrollIntoView({ block: "center" })
    statusRef.current?.focus()
  }

  const notice =
    phase === "idle" ? null : building ? (
      <div data-map-notice aria-hidden="true" className={PILL}>
        <Loader2 className="size-4 shrink-0 animate-spin text-v-violet-300 motion-reduce:animate-none" />
        Building map
      </div>
    ) : phase === "ready" ? (
      <button
        type="button"
        data-map-notice
        className={PILL}
        onClick={() => {
          setNoticeDone(true)
          open(root.current?.querySelector<HTMLElement>("[data-map-trigger]") ?? null)
        }}
      >
        <MapIcon />
        Map ready · View map
      </button>
    ) : (
      <button type="button" data-map-notice className={PILL} onClick={seeWhy}>
        <CircleAlert aria-hidden="true" className="size-4 shrink-0 text-v-ink-3" />
        Map not built · See why
      </button>
    )

  return (
    <div ref={root} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 font-v-sans" data-map-phase={phase}>
      {phase === "idle" && (
        <>
          <button type="button" className={BUTTON} onClick={run}>
            <MapIcon />
            Map the evidence
          </button>
          <span className="text-[13.5px] text-v-ink-3">Uses 1 extra run</span>
        </>
      )}
      {building && (
        <button type="button" className={`${BUTTON} cursor-default`} aria-busy="true" aria-disabled="true">
          <span aria-hidden="true" className="size-2 shrink-0 rounded-full border-[1.5px] border-v-violet-300" />
          Building map
        </button>
      )}
      {phase === "ready" && (
        <button
          type="button"
          className={BUTTON}
          onClick={(e) => open(e.currentTarget)}
          disabled={opening}
          aria-busy={opening}
          data-map-trigger={messageId}
        >
          <MapIcon />
          View map
        </button>
      )}
      {counts && <span className="font-v-mono text-xs text-v-ink-3">{counts}</span>}
      {phase === "failed" && <CircleAlert aria-hidden="true" className="size-[18px] shrink-0 text-destructive" />}
      {slot && autoStart && !noticeDone && !inView && notice && createPortal(notice, slot)}
      <p
        ref={statusRef}
        role="status"
        aria-live="polite"
        tabIndex={-1}
        className={
          message ? `text-[13.5px] leading-snug outline-none ${building ? "text-v-ink-3" : "text-v-ink-body"}` : "sr-only"
        }
      >
        {building && <span className="sr-only">Building map. </span>}
        {phase === "ready" ? "Map ready." : message}
      </p>
      {RETRY.includes(phase) && (
        <button type="button" className={BUTTON} onClick={run}>
          Try again
        </button>
      )}
      {phase === "signed_out" && (
        <a className={BUTTON} href={href}>
          Sign in
        </a>
      )}
    </div>
  )
}
