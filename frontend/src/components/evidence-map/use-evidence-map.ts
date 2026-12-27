"use client"

import axios from "axios"
import { useCallback, useEffect, useState } from "react"
import { refreshHistory } from "@/lib/api"
import { API_BASE_URL, RateLimitedError, UnauthenticatedError, authGet, authPost } from "@/lib/auth-fetch"
import type { EvidenceMap, EvidenceMapState, MapResponse, MapStage } from "./types"

export type Phase =
  | "idle"
  | "checking"
  | "building"
  | "ready"
  | "failed"
  | "no_map"
  | "busy"
  | "limit"
  | "unavailable"
  | "too_many_attempts"
  | "signed_out"
  | "offline"

export interface MapView {
  phase: Phase
  message: string
  map: EvidenceMap | null
}

export const COPY = {
  failed: "Couldn't build the map. You weren't charged.",
  noMap: "Too little of this answer is backed by its sources to make a map. You weren't charged.",
  tooManyAttempts: "This map couldn't be built after 3 tries. You can try again in 24 hours.",
  busy: "Another map is still being built. Try again in a minute.",
  unavailable: "Evidence maps aren't available right now.",
  signedOut: "You're signed out. Sign in to map this answer.",
  offline: "You're offline. The map will be checked again when you're back online.",
}

const STAGES: Record<MapStage, string> = {
  reading: "Reading sources",
  finding: "Finding the steps",
  checking: "Checking quotes",
}

export const NEW_SEEN_KEY = "evidenceMapNewSeen"
export const POLL_MS = 3000
const POLL_LIMIT_MS = 6 * 60 * 1000
const MAP_URL = `${API_BASE_URL}/api/evidence-map`

const view = (phase: Phase, message = "", map: EvidenceMap | null = null): MapView => ({ phase, message, map })

function fromState(state: EvidenceMapState): MapView {
  switch (state.status) {
    case "building":
      return view("building")
    case "ready":
      return view("ready")
    case "failed":
      return view("failed", COPY.failed)
    case "no_map":
      return view("no_map", COPY.noMap)
    case "too_many_attempts":
      return view("too_many_attempts", COPY.tooManyAttempts)
    default:
      return view("idle")
  }
}

function fromResponse(body: MapResponse): MapView {
  if (body.status === "ready" && body.map) return view("ready", "", body.map)
  if (body.status === "no_map") return view("no_map", body.message || COPY.noMap)
  if (body.status === "building") return view("building", (body.stage && STAGES[body.stage]) ?? "")
  if (body.status === "too_many_attempts") return view("too_many_attempts", COPY.tooManyAttempts)
  return view("failed", COPY.failed)
}

function isNotFound(error: unknown): boolean {
  return axios.isAxiosError(error) && error.response?.status === 404
}

function fromError(error: unknown): MapView {
  if (error instanceof UnauthenticatedError) return view("signed_out", COPY.signedOut)
  if (error instanceof RateLimitedError) {
    if (error.limit === "user") return view("limit", error.message)
    if (error.limit) return view("unavailable", error.message)
    return view("busy", error.message || COPY.busy)
  }
  if (axios.isAxiosError(error)) {
    const res = error.response
    if (!res) return view("offline", COPY.offline)
    if (res.status === 401) return view("signed_out", COPY.signedOut)
    const detail = (res.data as { detail?: unknown } | undefined)?.detail as
      | { code?: string; message?: string }
      | string
      | undefined
    if (res.status === 409 && detail && typeof detail === "object") {
      if (detail.code === "in_progress") return view("building")
      if (detail.code === "too_many_attempts") return view("too_many_attempts", detail.message || COPY.tooManyAttempts)
      return view("unavailable", detail.message || COPY.unavailable)
    }
    if (res.status === 404 || res.status === 503) return view("unavailable", COPY.unavailable)
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) return view("offline", COPY.offline)
  return view("failed", COPY.failed)
}

const lastSeen = new Map<string, MapView>()

export function forgetMapViews() {
  lastSeen.clear()
}

export function useEvidenceMap(sessionId: string, messageId: string, state: EvidenceMapState) {
  const key = `${sessionId}:${messageId}`
  const [current, setView] = useState<MapView>(() => lastSeen.get(key) ?? fromState(state))
  const [posting, setPosting] = useState(false)

  const setCurrent = useCallback(
    (next: MapView) => {
      const before = lastSeen.get(key)?.phase ?? state.status
      if (next.phase === "ready" && before !== "ready") refreshHistory()
      lastSeen.set(key, next.phase === "checking" ? view("building") : next)
      setView(next)
    },
    [key, state.status]
  )

  const fetchMap = useCallback(
    () => authGet<MapResponse>(MAP_URL, { params: { session_id: sessionId, message_id: messageId } }),
    [sessionId, messageId]
  )

  const start = useCallback(async () => {
    setCurrent(view("checking"))
    try {
      const body = await fetchMap()
      if (body.status !== "failed") {
        setCurrent(fromResponse(body))
        return
      }
    } catch (error) {
      if (!isNotFound(error)) {
        setCurrent(fromError(error))
        return
      }
    }
    setPosting(true)
    setCurrent(view("building", STAGES.reading))
    try {
      setCurrent(fromResponse(await authPost<MapResponse>(MAP_URL, { session_id: sessionId, message_id: messageId })))
    } catch (error) {
      const failed = fromError(error)
      setCurrent(failed)
      if (failed.phase === "failed") {
        try {
          const body = await fetchMap()
          if (body.status === "too_many_attempts") setCurrent(fromResponse(body))
        } catch {}
      }
    } finally {
      setPosting(false)
    }
  }, [fetchMap, sessionId, messageId, setCurrent])

  const load = useCallback(async (): Promise<EvidenceMap | null> => {
    if (current.map) return current.map
    try {
      const next = fromResponse(await fetchMap())
      setCurrent(next)
      return next.map
    } catch (error) {
      setCurrent(isNotFound(error) ? view("idle") : fromError(error))
      return null
    }
  }, [current.map, fetchMap, setCurrent])

  useEffect(() => {
    if (current.phase !== "building") return
    const started = Date.now()
    // Polls can overlap on a slow connection; a reply older than one already used is dropped.
    let sent = 0
    let used = 0
    const isLate = (n: number) => {
      if (n < used) return true
      used = n
      return false
    }
    const timer = window.setInterval(async () => {
      if (document.hidden) return
      const n = ++sent
      try {
        const body = await fetchMap()
        if (isLate(n)) return
        const running = body.status === "building"
        // This tab's own request decides how the build ends; until then a poll only reads the stage.
        if (posting && (!running || lastSeen.get(key)?.phase !== "building")) return
        if (running && !posting && Date.now() - started > POLL_LIMIT_MS) setCurrent(view("failed", COPY.failed))
        else setCurrent(fromResponse(body))
      } catch (error) {
        if (!posting && !isLate(n)) setCurrent(isNotFound(error) ? view("idle") : fromError(error))
      }
    }, POLL_MS)
    return () => {
      used = Infinity
      window.clearInterval(timer)
    }
  }, [current.phase, posting, key, fetchMap, setCurrent])

  const recheck = useCallback(async () => {
    try {
      setCurrent(fromResponse(await fetchMap()))
    } catch (error) {
      setCurrent(isNotFound(error) ? view("idle") : fromError(error))
    }
  }, [fetchMap, setCurrent])

  useEffect(() => {
    if (current.phase !== "offline") return
    window.addEventListener("online", recheck)
    return () => window.removeEventListener("online", recheck)
  }, [current.phase, recheck])

  useEffect(() => {
    if (current.phase !== "ready") return
    try {
      window.localStorage.setItem(NEW_SEEN_KEY, "1")
    } catch {}
  }, [current.phase])

  return { view: current, start, load }
}
