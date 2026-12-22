// A voice-mode recording: what the mic, recognizer and player did (inputs), what the app decided
// (decisions), and when the tester spoke (labels). Built from the opt-in debug log.
import { splitSentences } from "@/lib/voice/speech-chunks"
import { DEFAULT_GATE } from "@/lib/voice/turn-detector"

export type TapAction =
  | "retryMic" | "toggleMute" | "askUncertain" | "dismissUncertain" | "cancel"
  | "askInstead" | "dismissAskInstead" | "interrupt" | "resume" | "askThis"

export type Input =
  | { t: number; type: "result"; rec: number; index: number; isFinal: boolean; text: string }
  | { t: number; type: "rec-end"; rec: number }
  | { t: number; type: "level"; db: number }
  | { t: number; type: "pos"; pos: number; dur: number }
  | { t: number; type: "chunk-end"; chunk: number }
  | { t: number; type: "answer"; chunks: string[]; text?: string }
  | { t: number; type: "tap"; action: TapAction }
  | { t: number; type: "close" }

export type DecisionKind =
  | "candidate" | "classify" | "send" | "uncertain" | "dropped" | "clipped" | "command" | "interrupt"
export type Decision = { t: number; kind: DecisionKind; key?: string }

/** The tester pressed M as they started speaking; `phrase` is the matching script line, if any. */
export type Label = { t: number; n: number; phrase: string | null; note?: string }

export type Condition = "speakers" | "headphones" | "say" | "lab"
/** exact: the replay reproduced the run's decisions at import. inputs-only: no app ran (voice lab). */
export type Fidelity = "exact" | "inputs-only"

export interface Meta {
  name: string
  date: string
  condition: Condition
  lang: string
  version: string
  fingerprint?: string
  fidelity: Fidelity
  meter: boolean
  positions: "logged" | "exact"
  blankedWords: number
  notes: string[]
}

export interface Recording {
  meta: Meta
  script: string[]
  inputs: Input[]
  decisions: Decision[]
  labels: Label[]
}

export type LogEntry = { t: number; kind: string; [key: string]: unknown }

const DECISION_KINDS = new Set(["candidate", "classify", "send", "uncertain", "dropped", "interrupt"])

/** The app's decisions in a debug log, in the form a replay is compared on. */
export function decisionsOf(entries: LogEntry[], t0 = 0): Decision[] {
  const out: Decision[] = []
  for (const e of entries) {
    const t = e.t - t0
    if (e.kind === "new-gen" && (e.reason === "clipped" || e.reason === "command")) out.push({ t, kind: e.reason })
    if (!DECISION_KINDS.has(e.kind)) continue
    if (e.kind === "send") out.push({ t, kind: "send", key: String(e.text ?? "") })
    else if (e.kind === "classify") out.push({ t, kind: "classify", key: String(e.outcome ?? "") })
    else out.push({ t, kind: e.kind as DecisionKind })
  }
  return out
}

/** `[voice] {json}` lines from a DevTools console save; other lines are ignored. */
export function parseConsole(text: string): LogEntry[] {
  const out: LogEntry[] = []
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/\[voice\]\s+(\{.*\})\s*$/)
    if (!m) continue
    try {
      out.push(JSON.parse(m[1]) as LogEntry)
    } catch {
      throw new Error(`Unreadable [voice] line (cut short by the console?): ${line.slice(0, 80)}`)
    }
  }
  return out
}

export interface FromLogOptions {
  name: string
  condition: Condition
  script?: string[]
  notes?: string[]
}

const FLOOR_DB = -60
// The live room floor isn't logged. Below minDb - marginDb, minDb alone gates, as every logged onset passed.
const ROOM_DB = DEFAULT_GATE.minDb - DEFAULT_GATE.marginDb - 5
// The gate reports onset on the 2nd loud frame and offset 150 ms after the last.
const ONSET_LEAD_MS = (DEFAULT_GATE.onsetFrames - 1) * 20
const OFFSET_LAG_MS = DEFAULT_GATE.hangoverMs - 20

export function fromLog(entries: LogEntry[], opts: FromLogOptions): Recording {
  const open = entries.find((e) => e.kind === "open")
  const t0 = open?.t ?? entries[0]?.t ?? 0
  const notes = [...(opts.notes ?? [])]
  const inputs: Input[] = []
  const recOf = new Map<number, number>()
  let recs = 0
  const recFor = (gen: number) => {
    if (!recOf.has(gen)) recOf.set(gen, recs++)
    return recOf.get(gen)!
  }

  let meter = false
  let truncated = 0

  const edges = entries.filter((e) => e.kind === "meter-edge")
  for (const e of entries) {
    const t = e.t - t0
    switch (e.kind) {
      case "meter":
        meter = !!e.on
        break
      case "rec-start":
        recFor(Number(e.gen))
        break
      case "result": {
        const text = String(e.text ?? "")
        if (text.includes("…")) {
          truncated += 1
          break
        }
        // The position is what the app read when this result arrived, so it goes first.
        if (typeof e.pos === "number" && typeof e.dur === "number") inputs.push({ t, type: "pos", pos: e.pos, dur: e.dur })
        inputs.push({ t, type: "result", rec: recFor(Number(e.gen)), index: Number(e.index), isFinal: !!e.isFinal, text })
        break
      }
      case "rec-end":
        inputs.push({ t, type: "rec-end", rec: recFor(Number(e.gen)) })
        break
      case "speak":
        inputs.push({ t, type: "answer", chunks: e.chunks as string[] })
        break
      case "chunk-end":
        inputs.push({ t, type: "chunk-end", chunk: Number(e.chunk) })
        break
      case "tap":
        inputs.push({ t, type: "tap", action: e.action as TapAction })
        break
      case "close":
        inputs.push({ t, type: "close" })
        break
    }
  }

  for (let i = 0; i < edges.length; i++) {
    const e = edges[i]
    const t = e.t - t0
    if (e.edge === "onset") {
      const off = edges.slice(i + 1).find((x) => x.edge === "offset")
      const peak = typeof off?.peak === "number" ? off.peak : Math.max(Number(e.db), FLOOR_DB + 20)
      inputs.push({ t: t - ONSET_LEAD_MS, type: "level", db: peak })
    } else {
      inputs.push({ t: t - OFFSET_LAG_MS, type: "level", db: ROOM_DB })
    }
  }

  if (truncated) notes.push(`${truncated} results the console cut short were dropped`)
  inputs.sort((a, b) => a.t - b.t)

  const script = opts.script ?? []
  const labels: Label[] = entries
    .filter((e) => e.kind === "mark")
    .map((e) => ({ t: e.t - t0, n: Number(e.n), phrase: script[Number(e.n) - 1] ?? null }))

  return {
    meta: {
      name: opts.name,
      date: new Date().toISOString().slice(0, 10),
      condition: opts.condition,
      lang: String(open?.lang ?? ""),
      version: String(open?.version ?? "unknown"),
      fidelity: "exact",
      meter,
      positions: "logged",
      blankedWords: 0,
      notes,
    },
    script,
    inputs,
    decisions: decisionsOf(entries, t0),
    labels,
  }
}

/** Replaces each word of the given phrases with "xxx" everywhere, keeping word counts. */
export function blank(recording: Recording, phrases: string[]): Recording {
  let count = 0
  const pattern = phrases
    .filter(Boolean)
    .map((p) => new RegExp(`\\b${p.trim().split(/\s+/).map(escapeRe).join("\\s+")}\\b`, "gi"))
  const scrub = (text: string) =>
    pattern.reduce(
      (s, re) =>
        s.replace(re, (m) => {
          const words = m.split(/\s+/)
          count += words.length
          return words.map(() => "xxx").join(" ")
        }),
      text
    )
  const inputs = recording.inputs.map((i) => (i.type === "result" ? { ...i, text: scrub(i.text) } : i))
  const before = count
  const decisions = recording.decisions.map((d) => (d.key ? { ...d, key: scrub(d.key) } : d))
  count = before
  return { ...recording, inputs, decisions, meta: { ...recording.meta, blankedWords: recording.meta.blankedWords + count } }
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

type LabEvent = { t: number; kind: string; gen?: number; stale?: boolean; resultIndex?: number; results?: Array<[number, string, number]>; audioTime?: number | null; clip?: string; text?: string }
type LabSentence = { text: string; start: number; end: number }
export interface LabFile {
  label: string
  lang: string
  device: string
  startedAt: string
  t0: number
  events: LabEvent[]
  meter: Array<[number, number]>
  manifest?: Record<string, { duration: number; sentences: LabSentence[] }>
  prompts?: Array<[string, number]>
}

/**
 * Voice-lab files: the echo run played fixed clips while the tester stayed silent; the timing run
 * showed prompts to read aloud. Neither ran the app, so there are no decisions to check fidelity on.
 */
export function fromLab(lab: LabFile, opts: { name: string; chunk: (text: string) => string[] }): Recording {
  const t0 = lab.t0
  const inputs: Input[] = []
  const labels: Label[] = []
  const script: string[] = []
  const recOf = new Map<number, number>()
  const recFor = (gen: number) => {
    if (!recOf.has(gen)) recOf.set(gen, recOf.size)
    return recOf.get(gen)!
  }
  let clip: { boundaries: number[]; chunks: string[]; current: number; startT: number } | null = null
  let synthetic = 1000
  let lastEnded = -Infinity

  for (const e of lab.events) {
    const t = e.t - t0
    if (e.kind === "playing" && e.clip && lab.manifest) {
      const sentences = lab.manifest[e.clip].sentences
      const text = sentences.map((s) => s.text).join(" ")
      const chunks = opts.chunk(text)
      // Chunks are whole sentences at these lengths, so each chunk ends where its last sentence does.
      const boundaries: number[] = []
      let k = 0
      for (const c of chunks.slice(0, -1)) {
        k += splitSentences(c).length
        boundaries.push(sentences[k - 1].end)
      }
      boundaries.push(lab.manifest[e.clip].duration)
      const question = `tell me about ${e.clip}`
      script.push(question)
      // Clips are only ~3 s apart, so the question goes just after the last one ended.
      const q = Math.max(t - 4000, lastEnded + 100)
      labels.push({ t: q, n: script.length, phrase: question })
      inputs.push({ t: q, type: "level", db: -20 }, { t: q + 900, type: "level", db: -60 })
      inputs.push({ t: q + 300, type: "result", rec: synthetic++, index: 0, isFinal: true, text: question })
      inputs.push({ t, type: "answer", chunks, text })
      clip = { boundaries, chunks, current: 0, startT: t }
    } else if (e.kind === "ended" && clip) {
      lastEnded = t
      for (; clip.current < clip.chunks.length; clip.current++) inputs.push({ t, type: "chunk-end", chunk: clip.current })
      clip = null
    } else if (e.kind === "prompt" && e.text) {
      const phrase = e.text.replace(/\s*…\s*/g, " ").trim()
      script.push(phrase)
      labels.push({ t, n: script.length, phrase })
    } else if (e.kind === "onend" && e.gen !== undefined) {
      inputs.push({ t, type: "rec-end", rec: recFor(e.gen) })
    } else if (e.kind === "result" && !e.stale && e.results && e.gen !== undefined) {
      if (clip && typeof e.audioTime === "number") {
        while (clip.current < clip.chunks.length - 1 && e.audioTime >= clip.boundaries[clip.current]) {
          inputs.push({ t, type: "chunk-end", chunk: clip.current++ })
        }
        const from = clip.current ? clip.boundaries[clip.current - 1] : 0
        inputs.push({ t, type: "pos", pos: e.audioTime - from, dur: clip.boundaries[clip.current] - from })
      }
      // The lab stored [isFinal, transcript, confidence] for each result from resultIndex on.
      e.results.forEach(([fin, text], k) =>
        inputs.push({ t, type: "result", rec: recFor(e.gen!), index: e.resultIndex! + k, isFinal: !!fin, text })
      )
    }
  }
  for (const [mt, db] of lab.meter) inputs.push({ t: mt - t0, type: "level", db })
  inputs.sort((a, b) => a.t - b.t)

  return {
    meta: {
      name: opts.name,
      date: lab.startedAt.slice(0, 10),
      condition: "lab",
      lang: lab.lang,
      version: "lab",
      fidelity: "inputs-only",
      meter: lab.meter.length > 0,
      positions: "exact",
      blankedWords: 0,
      notes: [`voice lab "${lab.label}" on ${lab.device}`],
    },
    script,
    inputs,
    decisions: [],
    labels,
  }
}
