// Runs only under `npm run eval:voice:import`: converts a recording, shows what it holds for review,
// checks the replay reproduces it, and files it under its split's folder.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { toSpeechText } from "@/lib/speech-text"
import { chunkSpeech } from "@/lib/voice/speech-chunks"
import { codeFingerprint, splitDir } from "./dataset"
import {
  blank, fromLab, fromLog, parseConsole,
  type Condition, type LabFile, type Recording,
} from "./recording"
import { firstDivergence, replay } from "./replay"

interface ImportOptions {
  file: string
  name: string
  split: "dev" | "holdout"
  condition: Condition
  script?: string
  blank: string[]
  lab?: boolean
  force?: boolean
}

const raw = process.env.VOICE_IMPORT
const chunk = (text: string) => chunkSpeech(toSpeechText(text))

export function convert(o: ImportOptions): Recording {
  const text = readFileSync(o.file, "utf8")
  const script = o.script ? readFileSync(o.script, "utf8").split("\n").map((l) => l.trim()).filter(Boolean) : undefined
  let rec: Recording
  if (o.lab) rec = fromLab(JSON.parse(text) as LabFile, { name: o.name, chunk })
  else {
    const entries = parseConsole(text)
    for (const kind of ["open", "speak"]) {
      if (!entries.some((e) => e.kind === kind)) throw new Error(`No "${kind}" entry: was voiceDebug on and the console level Verbose?`)
    }
    rec = fromLog(entries, { name: o.name, condition: o.condition, script })
  }
  return o.blank.length ? blank(rec, o.blank) : rec
}

/** Words heard that are neither the answer's nor a script phrase's, each with a little context. */
export function forReview(rec: Recording): string[] {
  const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9' ]+/g, " ").split(/\s+/).filter(Boolean)
  const known = new Set(
    rec.inputs.flatMap((x) => (x.type === "answer" ? words(x.chunks.join(" ")) : [])).concat(rec.script.flatMap(words))
  )
  const seen = new Map<string, string>()
  for (const x of rec.inputs) {
    if (x.type !== "result" || !x.isFinal) continue
    const w = words(x.text)
    w.forEach((t, i) => {
      if (!known.has(t) && t !== "xxx") seen.set(t, w.slice(Math.max(0, i - 3), i + 4).join(" "))
    })
  }
  return [...seen].map(([word, context]) => `${word}  ("${context}")`)
}

describe.skipIf(!raw)("voice eval: import a recording", () => {
  it("converts, shows it for review, checks fidelity and files it", async () => {
    const o = JSON.parse(raw!) as ImportOptions
    const rec = convert(o)
    const target = path.join(splitDir(o.split), `${o.name}.json`)
    if (existsSync(target) && !o.force) throw new Error(`${target} exists; pass --force to replace it`)

    const review = forReview(rec)
    const lines = [
      `${rec.meta.name}: ${rec.inputs.filter((x) => x.type === "result").length} results, ${rec.labels.length} marks, ` +
        `${rec.decisions.length} decisions, ${rec.meta.blankedWords} words blanked`,
      ...rec.meta.notes,
      `Words heard outside the answer and script (${review.length}). Blank anything private with --blank "<word or phrase>":`,
      ...review.map((r) => `  - ${r}`),
    ]
    console.log(lines.join("\n"))

    if (rec.meta.fidelity === "exact") {
      const out = await replay(rec)
      const at = firstDivergence(rec.decisions, out.decisions)
      if (at !== null) {
        const detail =
          o.split === "holdout"
            ? `${rec.decisions.length} recorded vs ${out.decisions.length} replayed decisions`
            : JSON.stringify({ recorded: rec.decisions, replayed: out.decisions }, null, 1)
        throw new Error(`Rejected: the replay diverges from the recording at ${at} ms. ${detail}`)
      }
      rec.meta.fingerprint = codeFingerprint()
      console.log(`Fidelity: all ${rec.decisions.length} decisions reproduced.`)
    }
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, JSON.stringify(rec) + "\n")
    console.log(`Saved ${path.relative(process.cwd(), target)}. Review it before committing.`)
    expect(existsSync(target)).toBe(true)
  }, 600_000)
})
