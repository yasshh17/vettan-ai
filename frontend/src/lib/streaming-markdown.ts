/** Hide half-written markdown so it doesn't flash as raw syntax while streaming. */
export function trimIncompleteMarkdown(text: string): string {
  let out = trimPartialTable(text)

  const lastLinkStart = out.lastIndexOf("[")
  if (lastLinkStart !== -1 && /^\[[^\]]*$|^\[[^\]]*\]\([^)]*$/.test(out.slice(lastLinkStart))) {
    out = out.slice(0, lastLinkStart)
  }

  if ((out.match(/\*\*/g) || []).length % 2 === 1) {
    out = out.slice(0, out.lastIndexOf("**"))
  }

  return out
}

function isDelimiterRow(line: string): boolean {
  return /^[\s|:-]+$/.test(line) && line.includes("-") && line.includes("|")
}

// Without a finished delimiter row a table is just pipe-separated text, so hold the block back.
// A half-typed "|---|" still looks like a delimiter, so it only counts once the next line starts.
function trimPartialTable(text: string): string {
  const lines = text.split("\n")
  let end = lines.length
  while (end > 0 && lines[end - 1].trim() === "") end--
  let start = end
  while (start > 0 && /^\s*\|/.test(lines[start - 1])) start--
  if (start === end) return text

  const delimiter = lines.slice(start, end).findIndex(isDelimiterRow)
  if (delimiter !== -1 && start + delimiter < end - 1) return text
  return start > 0 ? lines.slice(0, start).join("\n") + "\n" : ""
}
