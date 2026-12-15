/** Mirrors prepare_text_for_speech in backend/audio/tts.py; keep the two in step. */
const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim())

const isTableRow = (line: string) => /^\s*\|/.test(line)
const isDelimiterRow = (line: string) => isTableRow(line) && /-/.test(line) && /^[\s|:-]+$/.test(line)

// Each value is spoken with its column's name, or the listener can't tell TCP's from UDP's.
function speakTables(text: string): string {
  const lines = text.split("\n")
  const out: string[] = []
  let headers: string[] | null = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!isTableRow(line)) {
      headers = null
      out.push(line)
    } else if (isDelimiterRow(line)) {
      continue
    } else if (headers === null && i + 1 < lines.length && isDelimiterRow(lines[i + 1])) {
      headers = cells(line)
    } else {
      const row = cells(line)
      if (row.every((cell) => cell === "")) continue
      const spoken = row.map((cell, n) => {
        const value = cell || "none"
        return n === 0 || !headers?.[n] ? value : `${headers[n]}: ${value}`
      })
      out.push(spoken.join(". ") + ".")
    }
  }
  return out.join("\n")
}

export function toSpeechText(markdown: string): string {
  return speakTables(
    markdown
      .replace(/^#+\s+/gm, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/\[Source:[^\]]+\]/g, "")
  )
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/```[^`]*```/g, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}
