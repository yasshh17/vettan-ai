// Scores a replay against the tester's marks. The windows are fixed in advance and never tuned per change.
import { phaseAt, type ReplayResult } from "./replay"
import type { Input, Recording } from "./recording"

/** Longest recognizer lag measured (9 s, 2026-12-22 run), rounded up. */
export const WINDOW_MS = 10_000
/** A spoken question is sent at most this long after its mark. */
export const SEND_WINDOW_MS = 15_000
/** A send with more of its words than this copied from the answer is echo, whatever mark is near. */
export const ECHO_SHARE = 0.5

export interface Metrics {
  playbackMs: number
  unintendedSends: number
  falsePauses: number
  interruptMarks: number
  caught: number
  latencies: number[]
  chromeMisses: number
  questions: number
  wer: number[]
  held: number
  ambiguous: number
  /** Interruptions that ended in a held question instead of a plain pause. */
  interruptHeld: number
  clipped: number
  sendDelays: number[]
  /** The share of the counts above that came after the replay first left the recording's path. */
  afterDivergence: { falsePauses: number; unintendedSends: number }
}

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9' ]+/g, " ").split(/\s+/).filter(Boolean)

/** Word error rate: edits needed to turn the sent text into the script phrase, per phrase word. */
export function wordErrorRate(expected: string, actual: string): number {
  const a = words(expected)
  const b = words(actual)
  if (!a.length) return b.length ? 1 : 0
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[b.length] / a.length
}

export function score(recording: Recording, out: ReplayResult): Metrics {
  const marks = recording.labels.map((l) => ({ ...l, phase: phaseAt(out.phases, l.t) }))
  // Once playback is paused there's nothing left to interrupt: what's said next is a question.
  const interruptMarks = marks.filter((m) => m.phase === "speaking")
  const questionMarks = marks.filter((m) => m.phase !== "speaking")
  const diverged = out.divergedAt ?? Infinity
  const m: Metrics = {
    playbackMs: out.playbackMs,
    unintendedSends: 0,
    falsePauses: 0,
    interruptMarks: interruptMarks.length,
    caught: 0,
    latencies: [],
    chromeMisses: 0,
    questions: questionMarks.length,
    wer: [],
    held: 0,
    ambiguous: 0,
    interruptHeld: 0,
    clipped: 0,
    sendDelays: [],
    afterDivergence: { falsePauses: 0, unintendedSends: 0 },
  }

  const pauseUsed = new Set<number>()
  for (const d of out.decisions.filter((d) => d.kind === "candidate")) {
    const mark = interruptMarks.find((x) => !pauseUsed.has(x.n) && x.t <= d.t && d.t - x.t <= WINDOW_MS)
    if (mark) {
      pauseUsed.add(mark.n)
      m.caught += 1
      m.latencies.push(d.t - mark.t)
    } else {
      m.falsePauses += 1
      if (d.t >= diverged) m.afterDivergence.falsePauses += 1
    }
  }

  const offsets = out.log.filter((e) => e.kind === "meter-edge" && e.edge === "offset").map((e) => e.t)
  const sendUsed = new Set<number>()
  for (const d of out.decisions.filter((d) => d.kind === "send")) {
    const mark = [...marks].reverse().find((x) => !sendUsed.has(x.n) && x.t <= d.t && d.t - x.t <= SEND_WINDOW_MS)
    const echo = !!mark?.phrase && echoShare(d.key ?? "", answerAt(recording.inputs, d.t), mark.phrase) > ECHO_SHARE
    if (!mark || echo) {
      m.unintendedSends += 1
      if (d.t >= diverged) m.afterDivergence.unintendedSends += 1
      continue
    }
    sendUsed.add(mark.n)
    if (mark.phrase) m.wer.push(wordErrorRate(mark.phrase, d.key ?? ""))
    const end = offsets.filter((t) => t >= mark.t && t <= d.t).at(-1)
    if (mark.phase !== "speaking" && end !== undefined) m.sendDelays.push(d.t - end)
  }

  for (const mark of interruptMarks) {
    if (pauseUsed.has(mark.n)) continue
    if (!newWordsAfter(recording.inputs, mark.t)) m.chromeMisses += 1
  }

  for (const d of out.decisions) {
    if (d.kind === "clipped") m.clipped += 1
    const ambiguous = d.kind === "classify" && d.key === "ambiguous"
    if (!ambiguous && d.kind !== "uncertain" && d.kind !== "dropped") continue
    const mark = [...marks].reverse().find((x) => x.t <= d.t && d.t - x.t <= SEND_WINDOW_MS)
    if (mark?.phase === "speaking") m.interruptHeld += 1
    else if (ambiguous) m.ambiguous += 1
    else m.held += 1
  }
  return m
}

function answerAt(inputs: Input[], t: number): string[] {
  const answer = [...inputs].reverse().find((x) => x.type === "answer" && x.t <= t)
  return answer && answer.type === "answer" ? words(answer.chunks.join(" ")) : []
}

/** Share of the sent words inside a three-word run found in the answer but not in the marked phrase. */
export function echoShare(sent: string, answer: string[], phrase: string): number {
  const s = words(sent)
  const runs = (ws: string[]) => new Set(ws.slice(2).map((_, i) => ws.slice(i, i + 3).join(" ")))
  const fromAnswer = runs(answer)
  const fromPhrase = runs(words(phrase))
  const covered = new Set<number>()
  for (let i = 0; i + 3 <= s.length; i++) {
    const run = s.slice(i, i + 3).join(" ")
    if (fromAnswer.has(run) && !fromPhrase.has(run)) [i, i + 1, i + 2].forEach((k) => covered.add(k))
  }
  return s.length ? covered.size / s.length : 0
}

/** Did the recognizer return any word that isn't in the answer, within the window after a mark? */
function newWordsAfter(inputs: Input[], t: number): boolean {
  const known = new Set(answerAt(inputs, t))
  return inputs.some(
    (x) => x.type === "result" && x.t > t && x.t - t <= WINDOW_MS && words(x.text).some((w) => !known.has(w))
  )
}

export interface Totals {
  recordings: number
  playbackMin: number
  unintendedSends: number
  falsePauses: number
  falsePausesPer10m: number
  interruptMarks: number
  recall: number | null
  latencyP50: number | null
  latencyP95: number | null
  chromeMisses: number
  questions: number
  meanWer: number | null
  heldPerQuestion: number | null
  heldPerInterruption: number | null
  clippedPerQuestion: number | null
  sendDelayP50: number | null
  afterDivergence: number
}

function quantile(xs: number[], q: number): number | null {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))])
}

export function totals(all: Metrics[]): Totals {
  const sum = (f: (m: Metrics) => number) => all.reduce((a, m) => a + f(m), 0)
  const playbackMs = sum((m) => m.playbackMs)
  const marks = sum((m) => m.interruptMarks)
  const questions = sum((m) => m.questions)
  const wer = all.flatMap((m) => m.wer)
  return {
    recordings: all.length,
    playbackMin: +(playbackMs / 60_000).toFixed(1),
    unintendedSends: sum((m) => m.unintendedSends),
    falsePauses: sum((m) => m.falsePauses),
    falsePausesPer10m: playbackMs ? +((sum((m) => m.falsePauses) / playbackMs) * 600_000).toFixed(2) : 0,
    interruptMarks: marks,
    recall: marks ? +(sum((m) => m.caught) / marks).toFixed(2) : null,
    latencyP50: quantile(all.flatMap((m) => m.latencies), 0.5),
    latencyP95: quantile(all.flatMap((m) => m.latencies), 0.95),
    chromeMisses: sum((m) => m.chromeMisses),
    questions,
    meanWer: wer.length ? +(wer.reduce((a, b) => a + b, 0) / wer.length).toFixed(2) : null,
    heldPerQuestion: questions ? +(sum((m) => m.held + m.ambiguous) / questions).toFixed(2) : null,
    heldPerInterruption: marks ? +(sum((m) => m.interruptHeld) / marks).toFixed(2) : null,
    clippedPerQuestion: questions ? +(sum((m) => m.clipped) / questions).toFixed(2) : null,
    sendDelayP50: quantile(all.flatMap((m) => m.sendDelays), 0.5),
    afterDivergence: sum((m) => m.afterDivergence.falsePauses + m.afterDivergence.unintendedSends),
  }
}

export type Split = "dev" | "holdout"
export type Baseline = Partial<Record<Split, Totals>>
export interface Failure {
  split: Split
  metric: string
  value: number | null
  limit: string
}

/** Hard gates on every scored recording, then no regression against the stored baseline. */
export function gates(split: Split, t: Totals, baseline?: Totals): Failure[] {
  const f: Failure[] = []
  const fail = (metric: string, value: number | null, limit: string) => f.push({ split, metric, value, limit })
  if (t.unintendedSends > 0) fail("unintendedSends", t.unintendedSends, "= 0")
  if (split === "dev" && t.falsePauses > 0) fail("falsePauses", t.falsePauses, "= 0 on dev")
  if (!baseline) return f
  const worse = (metric: keyof Totals, value: number | null, limit: number | null, slack = 0, higherIsBetter = false) => {
    if (limit === null) return
    if (value === null) return fail(metric, null, `measured (baseline ${limit})`)
    if (higherIsBetter ? value < limit - slack : value > limit + slack)
      fail(metric, value, `${higherIsBetter ? ">=" : "<="} ${higherIsBetter ? limit - slack : limit + slack} (baseline)`)
  }
  // Fewer recordings or marks than the baseline means a gate below could pass by measuring less.
  for (const metric of ["recordings", "interruptMarks", "questions"] as const) {
    if (t[metric] < baseline[metric]) fail(metric, t[metric], `>= ${baseline[metric]} (baseline)`)
  }
  worse("falsePausesPer10m", t.falsePausesPer10m, baseline.falsePausesPer10m)
  worse("recall", t.recall, baseline.recall, 0, true)
  worse("latencyP95", t.latencyP95, baseline.latencyP95, 300)
  worse("heldPerQuestion", t.heldPerQuestion, baseline.heldPerQuestion)
  worse("heldPerInterruption", t.heldPerInterruption, baseline.heldPerInterruption)
  worse("clippedPerQuestion", t.clippedPerQuestion, baseline.clippedPerQuestion)
  worse("sendDelayP50", t.sendDelayP50, baseline.sendDelayP50, 200)
  return f
}

/** The baseline to store after a run, or null when a gate failed: a failing run never becomes the bar. */
export function baselineToWrite(stored: Baseline, next: Baseline, failures: Failure[]): Baseline | null {
  // A split with no recordings here (the holdout, in CI) keeps its stored baseline.
  return failures.length ? null : { ...stored, ...next }
}
