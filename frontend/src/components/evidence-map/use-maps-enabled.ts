"use client"

import { useEffect, useState } from "react"
import { API_BASE_URL, authGet } from "@/lib/auth-fetch"

export function useMapsEnabled(): boolean {
  const [enabled, setEnabled] = useState(false)
  useEffect(() => {
    let live = true
    authGet<{ enabled?: unknown }>(`${API_BASE_URL}/api/evidence-map/enabled`)
      .then((body) => live && setEnabled(body?.enabled === true))
      .catch(() => live && setEnabled(false))
    return () => {
      live = false
    }
  }, [])
  return enabled
}
