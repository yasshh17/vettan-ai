/** Hide half-written markdown so it doesn't flash as raw syntax while streaming. */
export function trimIncompleteMarkdown(text: string): string {
  const source = text.replace(/\r\n?/g, "\n")
  const fences = [...source.matchAll(FENCE_LINE)]
  // An odd number of fence lines means the text ends inside an open fence, where it is all just code.
  if (fences.length % 2 === 1) return source

  const last = fences[fences.length - 1]
  const lineEnd = last ? source.indexOf("\n", last.index) : 0
  const cut = lineEnd === -1 ? source.length : lineEnd
  return source.slice(0, cut) + trimOutsideFences(source.slice(cut))
}

const FENCE_LINE = /^[ \t]*(`{3,}|~{3,})/gm

function trimOutsideFences(text: string): string {
  const out = trimPartialTable(text)

  // Links and emphasis can't span a blank line, so only the last paragraph can be unfinished.
  const blank = out.lastIndexOf("\n\n")
  const head = blank === -1 ? "" : out.slice(0, blank + 2)
  let paragraph = blank === -1 ? out : out.slice(blank + 2)

  const lastLinkStart = paragraph.lastIndexOf("[")
  if (lastLinkStart !== -1 && looksLikeLinkStart(paragraph.slice(lastLinkStart + 1))) {
    paragraph = paragraph.slice(0, lastLinkStart)
  }

  // Drop only the dangling marker. A ** inside a word, like x**2, is almost always literal.
  const markers = markersOutsideCode(paragraph)
  const marker = markers[markers.length - 1]
  if (markers.length % 2 === 1 && !/[A-Za-z0-9]/.test(paragraph[marker - 1] ?? "")) {
    paragraph = paragraph.slice(0, marker) + paragraph.slice(marker + 2)
  }

  return head + paragraph
}

// `**kwargs` and `a ** b` are code, not emphasis.
function markersOutsideCode(paragraph: string): number[] {
  const found: number[] = []
  let inCode = false
  for (let i = 0; i < paragraph.length; i++) {
    if (paragraph[i] === "`") inCode = !inCode
    else if (!inCode && paragraph.startsWith("**", i)) {
      found.push(i)
      i++
    }
  }
  return found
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

  const block = lines.slice(start, end)
  const delimiter = block.findIndex(isDelimiterRow)
  // Prose with a pipe in inline code isn't a table: that takes a delimiter row or leading pipes.
  const looksTabular = delimiter !== -1 || block.every((line) => /^\s*\|/.test(line))
  if (!looksTabular) return text
  if (delimiter !== -1 && start + delimiter < end - 1) return text
  return start > 0 ? lines.slice(0, start).join("\n") + "\n" : ""
}
