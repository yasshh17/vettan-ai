/** Mirrors prepare_text_for_speech in backend/audio/tts.py; keep the two in step. */
const hasPipe = (line: string) => /(^|[^\\])\|/.test(line)

// Spaces, tabs and CR only: JS and Python disagree about the rest, and the two must speak the same text.
const trimWs = (value: string) => value.replace(/^[ \t\r]+|[ \t\r]+$/g, "")

function splitCells(line: string): string[] {
  let row = trimWs(line)
  if (row.startsWith("|")) row = row.slice(1)
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1)
  const cells: string[] = []
  let current = ""
  for (let i = 0; i < row.length; i++) {
    if (row[i] === "\\" && row[i + 1] === "|") {
      current += "|"
      i++
    } else if (row[i] === "|") {
      cells.push(trimWs(current))
      current = ""
    } else {
      current += row[i]
    }
  }
  cells.push(trimWs(current))
  return cells
}

const isDelimiterRow = (line: string, width: number) => {
  const cells = splitCells(line)
  return hasPipe(line) && cells.length === width && cells.every((cell) => /^:?-+:?$/.test(cell))
}

const isStrayDelimiter = (cells: string[]) => cells.every((cell) => /^:?-{3,}:?$/.test(cell))

// Each value is spoken with its column's name, or the listener can't tell TCP's from UDP's.
function speakTables(text: string): string {
  const lines = text.split("\n")
  const out: string[] = []
  let headers: string[] | null = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!hasPipe(line)) {
      headers = null
      out.push(line)
      continue
    }
    const cells = splitCells(line)
    const stray = isStrayDelimiter(cells)
    if (headers === null) {
      if (i + 1 < lines.length && isDelimiterRow(lines[i + 1], cells.length)) {
        headers = cells
        i++
        continue
      }
      if (stray) continue
      if (!/^[ \t]*\|/.test(line)) {
        out.push(line)
        continue
      }
    }
    if (cells.every((cell) => cell === "")) continue
    const spoken = cells.map((cell, n) => {
      const value = (!cell || /^-+$/.test(cell) ? "" : cell.replace(/\.+$/, "")) || "none"
      const label = headers?.[n]
      return label ? `${label}: ${value}` : value
    })
    out.push(spoken.join(". ") + ".")
  }
  return out.join("\n")
}

export function toSpeechText(markdown: string): string {
  const stripped = markdown
    .replace(/\r\n?/g, "\n")
    .replace(/^#+[ \t]+/gm, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\[Source:[^\]]+\]/g, "")
    .replace(/^[ \t]*[-*•][ \t]+/gm, "")
    .replace(/```[^`]*```/g, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
  return speakTables(stripped)
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]+/g, " ")
    .replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "")
}
