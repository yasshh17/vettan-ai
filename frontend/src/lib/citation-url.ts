export function normalizeUrl(url: string): string {
  const u = new URL(url)
  return `${u.hostname.replace(/^www\./, "").toLowerCase()}${u.pathname.replace(/\/$/, "")}${u.search}`
}

/** normalizeUrl for untrusted hrefs: null when the model wrote something that isn't a URL. */
export function citationKey(url: string): string | null {
  try {
    return normalizeUrl(url)
  } catch {
    return null
  }
}
