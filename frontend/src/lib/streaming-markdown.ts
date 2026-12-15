/** Hide half-written markdown so it doesn't flash as raw syntax while streaming. */
export function trimIncompleteMarkdown(text: string): string {
  const out = trimPartialTable(text)
  // Inside an open code fence a bracket or asterisks are just code.
  if ((out.match(/```/g) || []).length % 2 === 1) return out

  // Links and emphasis can't span a blank line, so only the last paragraph can be unfinished.
  const blank = out.lastIndexOf("\n\n")
  const head = blank === -1 ? "" : out.slice(0, blank + 2)
  let paragraph = blank === -1 ? out : out.slice(blank + 2)

  const lastLinkStart = paragraph.lastIndexOf("[")
  if (lastLinkStart !== -1 && looksLikeLinkStart(paragraph.slice(lastLinkStart + 1))) {
    paragraph = paragraph.slice(0, lastLinkStart)
  }

  // Drop only the dangling marker. A ** inside a word, like x**2, is almost always literal.
  const marker = paragraph.lastIndexOf("**")
  if (
    marker !== -1 &&
    (paragraph.match(/\*\*/g) || []).length % 2 === 1 &&
    !/[A-Za-z0-9]/.test(paragraph[marker - 1] ?? "")
  ) {
    paragraph = paragraph.slice(0, marker) + paragraph.slice(marker + 2)
  }

  return head + paragraph
}

// What follows a "[": the start of a citation, or a link whose URL has begun. Anything else is prose.
const looksLikeLinkStart = (rest: string) =>
  "Source".startsWith(rest) ||
  (rest.startsWith("Source") && !rest.includes("]")) ||
  /^[^\]]*\]\([^)]*$/.test(rest)

const hasUnescapedPipe = (line: string) => /(^|[^\\])\|/.test(line)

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
  while (start > 0 && hasUnescapedPipe(lines[start - 1])) start--
  if (start === end) return text

  const delimiter = lines.slice(start, end).findIndex(isDelimiterRow)
  if (delimiter !== -1 && start + delimiter < end - 1) return text
  return start > 0 ? lines.slice(0, start).join("\n") + "\n" : ""
}
