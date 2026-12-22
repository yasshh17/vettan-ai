import { describe, expect, it } from "vitest"
import type { Decision, Recording } from "./recording"
import type { ReplayResult } from "./replay"
import { WINDOW_MS, baselineToWrite, gates, score, totals, wordErrorRate } from "./score"

const rec = (labels: Recording["labels"], inputs: Recording["inputs"] = []): Recording => ({
  meta: {
    name: "t", date: "", condition: "say", lang: "en-GB", version: "dev", fidelity: "exact",
    meter: true, positions: "logged", blankedWords: 0, notes: [],
  },
  script: [],
  inputs,
  decisions: [],
  labels,
})

const out = (decisions: Decision[], extra: Partial<ReplayResult> = {}): ReplayResult => ({
  decisions,
  log: [],
  playbackMs: 600_000,
  phases: [
    { t: 0, phase: "listening" },
    { t: 10_000, phase: "speaking" },
    { t: 100_000, phase: "listening" },
  ],
  divergedAt: null,
  undelivered: 0,
  ...extra,
})

describe("voice eval: scoring", () => {
  it("a pause with no mark before it is a false pause", () => {
    const m = score(rec([]), out([{ t: 20_000, kind: "candidate" }]))
    expect(m.falsePauses).toBe(1)
    expect(m.caught).toBe(0)
  })

  it("a pause within the window after a mark during playback is a caught interruption", () => {
    const m = score(rec([{ t: 20_000, n: 1, phrase: "hey are you there" }]), out([{ t: 21_500, kind: "candidate" }]))
    expect(m).toMatchObject({ caught: 1, falsePauses: 0, interruptMarks: 1, latencies: [1500] })
  })

  it("the window edge: a pause at exactly 10 s counts, one just after is false", () => {
    const labels = [{ t: 20_000, n: 1, phrase: null }]
    expect(score(rec(labels), out([{ t: 20_000 + WINDOW_MS, kind: "candidate" }])).caught).toBe(1)
    expect(score(rec(labels), out([{ t: 20_001 + WINDOW_MS, kind: "candidate" }])).falsePauses).toBe(1)
  })

  it("a send with no mark is unintended: echo or noise sent as a question", () => {
    const m = score(rec([]), out([{ t: 120_000, kind: "send", key: "surgery remains the first option" }]))
    expect(m.unintendedSends).toBe(1)
    expect(totals([m]).unintendedSends).toBe(1)
    expect(gates("holdout", totals([m]))).toEqual([expect.objectContaining({ metric: "unintendedSends" })])
  })

  it("a question's send is matched to its mark and scored for word errors", () => {
    const m = score(
      rec([{ t: 2000, n: 1, phrase: "AI in marketing in 2026" }]),
      out([{ t: 5000, kind: "send", key: "AI in marketing in Penny 26" }])
    )
    expect(m.unintendedSends).toBe(0)
    expect(m.questions).toBe(1)
    expect(m.wer[0]).toBeCloseTo(2 / 5)
  })

  it("the answer's own words sent near a mark are echo hiding behind it, even misheard", () => {
    const answer = [{ t: 1000, type: "answer" as const, chunks: ["Surgery remains the first option for many solid tumors."] }]
    const m = score(
      rec([{ t: 2000, n: 1, phrase: "what causes inflation" }], answer),
      out([
        { t: 5000, kind: "send", key: "surgery remains the first auction" },
        { t: 8000, kind: "send", key: "what causes inflation" },
      ])
    )
    expect(m.unintendedSends).toBe(1)
    expect(m.wer).toEqual([0])
  })

  it("two marked questions said back to back and sent as one turn aren't echo", () => {
    const m = score(
      rec([
        { t: 2000, n: 1, phrase: "can you research about cancer treatment" },
        { t: 4000, n: 2, phrase: "AI in marketing in 2026" },
      ]),
      out([{ t: 7000, kind: "send", key: "Can you research about cancer treatment Ai in marketing in 2026" }])
    )
    expect(m.unintendedSends).toBe(0)
  })

  it("one mark can't justify two sends: a split question leaves one unintended", () => {
    const m = score(
      rec([{ t: 2000, n: 1, phrase: "can you research about cancer treatment" }]),
      out([
        { t: 4000, kind: "send", key: "can you research about cancer" },
        { t: 7000, kind: "send", key: "treatment" },
      ])
    )
    expect(m.unintendedSends).toBe(1)
  })

  it("misses after a divergence still count, and are also reported apart", () => {
    const m = score(rec([]), out([{ t: 50_000, kind: "candidate" }], { divergedAt: 40_000 }))
    expect(m.falsePauses).toBe(1)
    expect(m.afterDivergence.falsePauses).toBe(1)
  })

  it("an uncaught mark with no new words in the window is Chrome's miss, not the code's", () => {
    const inputs: Recording["inputs"] = [
      { t: 10_000, type: "answer", chunks: ["surgery remains the first option"] },
      { t: 21_000, type: "result", rec: 0, index: 0, isFinal: false, text: "surgery remains" },
    ]
    expect(score(rec([{ t: 20_000, n: 1, phrase: null }], inputs), out([])).chromeMisses).toBe(1)
    const heard = [...inputs, { t: 22_000, type: "result" as const, rec: 0, index: 0, isFinal: false, text: "surgery hey" }]
    expect(score(rec([{ t: 20_000, n: 1, phrase: null }], heard), out([])).chromeMisses).toBe(0)
  })

  it("a mark while playback is already paused is a question, not an interruption", () => {
    const phases = [
      { t: 0, phase: "listening" },
      { t: 10_000, phase: "speaking" },
      { t: 30_000, phase: "paused" },
      { t: 100_000, phase: "listening" },
    ]
    const m = score(
      rec([{ t: 40_000, n: 1, phrase: "which countries use the most nuclear power" }]),
      out([{ t: 45_000, kind: "send", key: "Which countries use the most nuclear power" }], { phases })
    )
    expect(m).toMatchObject({ interruptMarks: 0, questions: 1, wer: [0] })
  })

  it("a hold after an interruption counts against interruptions, not questions", () => {
    const m = score(
      rec([
        { t: 20_000, n: 1, phrase: "hey are you there" },
        { t: 110_000, n: 2, phrase: "what is fusion power" },
      ]),
      out([
        { t: 25_000, kind: "candidate" },
        { t: 26_000, kind: "classify", key: "ambiguous" },
        { t: 114_000, kind: "send", key: "what is fusion power" },
      ])
    )
    expect(m).toMatchObject({ ambiguous: 0, held: 0, interruptHeld: 1 })
    expect(totals([m])).toMatchObject({ heldPerQuestion: 0, heldPerInterruption: 1 })
  })

  it("baseline gates: worse recall or more false pauses fail; equal passes", () => {
    const base = totals([score(rec([{ t: 20_000, n: 1, phrase: null }]), out([{ t: 21_000, kind: "candidate" }]))])
    expect(gates("holdout", base, base)).toEqual([])
    const missed = totals([score(rec([{ t: 20_000, n: 1, phrase: null }]), out([]))])
    expect(gates("holdout", missed, base).map((f) => f.metric)).toContain("recall")
    const noisy = totals([score(rec([]), out([{ t: 30_000, kind: "candidate" }]))])
    expect(gates("holdout", noisy, base).map((f) => f.metric)).toContain("falsePausesPer10m")
    expect(gates("dev", noisy).map((f) => f.metric)).toContain("falsePauses")
  })

  it("baseline gates: a metric the baseline had can't go missing, and coverage can't shrink", () => {
    const base = totals([score(rec([{ t: 20_000, n: 1, phrase: null }]), out([{ t: 21_000, kind: "candidate" }]))])
    const none = totals([score(rec([]), out([]))])
    const metrics = gates("holdout", none, base).map((f) => f.metric)
    expect(metrics).toContain("recall")
    expect(metrics).toContain("latencyP95")
    expect(metrics).toContain("interruptMarks")
  })

  it("the baseline is only written from a run whose gates all pass", () => {
    const base = totals([score(rec([]), out([]))])
    expect(baselineToWrite({ holdout: base }, { dev: base }, [])).toEqual({ holdout: base, dev: base })
    const failed = gates("dev", totals([score(rec([]), out([{ t: 30_000, kind: "candidate" }]))]))
    expect(failed).not.toEqual([])
    expect(baselineToWrite({}, { dev: base }, failed)).toBeNull()
  })

  it("word error rate", () => {
    expect(wordErrorRate("what is fusion power", "what is fusion power")).toBe(0)
    expect(wordErrorRate("what is fusion power", "what fusion power")).toBe(0.25)
  })
})
