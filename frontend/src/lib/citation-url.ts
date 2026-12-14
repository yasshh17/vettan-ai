export function normalizeUrl(url: string): string {
  const u = new URL(url)
  const host = u.hostname.replace(/^www\./, "").toLowerCase()
  return `${host}${u.port ? `:${u.port}` : ""}${u.pathname.replace(/\/$/, "")}${u.search}`
}

/** normalizeUrl for untrusted hrefs: null when the model wrote something that isn't a URL. */
export function citationKey(url: string): string | null {
  try {
    return normalizeUrl(url)
  } catch {
    return null
  }
}
