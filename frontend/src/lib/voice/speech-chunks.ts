const SENTENCE_GAP = /(?<=[.!?]["')\]]*)\s+/
const ENDED = /[.!?:;]["')\]]*$/

/** A full stop must be followed by a space to end a sentence, so "3.5" and "U.S." stay whole. */
export function splitSentences(text: string): string[] {
  return text.split(/\n+/).flatMap((line) => {
    const parts = line.split(SENTENCE_GAP).map((s) => s.trim()).filter(Boolean)
    // Headings and list items arrive without a full stop; without one TTS runs them into the next line.
    if (parts.length && !ENDED.test(parts[parts.length - 1])) parts[parts.length - 1] += "."
    return parts
  })
}

function splitAtWord(text: string, max: number): [string, string] {
  let cut = text.lastIndexOf(" ", max)
  if (cut <= 0) cut = max
  return [text.slice(0, cut).trim(), text.slice(cut).trim()]
}

/** A short first chunk so speech starts quickly; the rest stay under one /api/audio call each. */
export function chunkSpeech(text: string, firstMax = 300, restMax = 3000): string[] {
  const chunks: string[] = []
  let current = ""
  const limit = () => (chunks.length === 0 ? firstMax : restMax)

  const add = (piece: string) => {
    if (current && current.length + 1 + piece.length > limit()) {
      chunks.push(current)
      current = ""
    }
    if (piece.length > limit()) {
      const [head, rest] = splitAtWord(piece, limit())
      chunks.push(head)
      if (rest) add(rest)
      return
    }
    current = current ? `${current} ${piece}` : piece
  }

  for (const sentence of splitSentences(text)) add(sentence)
  if (current) chunks.push(current)
  return chunks
}
