// The voice eval: every recording under evals/voice/ replayed through the current code and gated.
// Holdout recordings are reported only as totals, with no transcript text.
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { INTERRUPT_WORDS } from "@/lib/voice/echo-guard"
import type { Tuning } from "@/lib/voice/voice-session"
import { BASELINE, loadSplit, splitsToScore } from "./dataset"
import type { Recording } from "./recording"
import { replay } from "./replay"
import { baselineToWrite, gates, score, totals, type Baseline, type Metrics, type Split, type Totals } from "./score"
import { scriptedRecording } from "./scripted"

const REPORT = !!process.env.VOICE_EVAL_REPORT
const UPDATE = !!process.env.VOICE_EVAL_UPDATE

// The scripted session is dev's built-in interruption, so dev can fail on a missed one.
async function recordings(split: Split): Promise<Recording[]> {
  return split === "dev" ? [...loadSplit("dev"), await scriptedRecording()] : loadSplit(split)
}

async function scoreAll(recs: Recording[], tuning?: Partial<Tuning>) {
  const out: Array<{ rec: Recording; m: Metrics }> = []
  for (const rec of recs) out.push({ rec, m: score(rec, await replay(rec, { tuning })) })
  return out
}

const COLUMNS: Array<[string, (t: Totals) => unknown]> = [
  ["recs", (t) => t.recordings],
  ["play min", (t) => t.playbackMin],
  ["unintended sends", (t) => t.unintendedSends],
  ["false pauses", (t) => `${t.falsePauses} (${t.falsePausesPer10m}/10m)`],
  ["recall", (t) => (t.recall === null ? "-" : `${t.recall} of ${t.interruptMarks}`)],
  ["latency p50/p95", (t) => (t.latencyP50 === null ? "-" : `${t.latencyP50}/${t.latencyP95}`)],
  ["chrome misses", (t) => t.chromeMisses],
  ["questions", (t) => t.questions],
  ["WER", (t) => t.meanWer ?? "-"],
  ["held/q", (t) => t.heldPerQuestion ?? "-"],
  ["held/int", (t) => t.heldPerInterruption ?? "-"],
  ["clipped/q", (t) => t.clippedPerQuestion ?? "-"],
  ["send delay p50", (t) => t.sendDelayP50 ?? "-"],
  ["after divergence", (t) => t.afterDivergence],
]

function table(rows: Array<[string, Totals]>): string {
  const cells = [["", ...COLUMNS.map(([h]) => h)], ...rows.map(([name, t]) => [name, ...COLUMNS.map(([, f]) => String(f(t)))])]
  const widths = cells[0].map((_, i) => Math.max(...cells.map((r) => r[i].length)))
  return cells.map((r) => r.map((c, i) => c.padEnd(widths[i])).join("  ")).join("\n")
}

function byCondition(scored: Array<{ rec: Recording; m: Metrics }>): Array<[string, Totals]> {
  const groups = new Map<string, Metrics[]>()
  for (const { rec, m } of scored) groups.set(rec.meta.condition, [...(groups.get(rec.meta.condition) ?? []), m])
  return [...groups].map(([c, ms]) => [c, totals(ms)])
}

describe("voice eval", () => {
  it("every split passes its gates against the stored baseline", async () => {
    const baseline: Baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")) : {}
    const report: string[] = []
    const next: Baseline = {}
    const failures = []
    const splits = splitsToScore()
    if (!splits.includes("holdout")) report.push("holdout: skipped (npm run eval:voice scores it)")
    for (const split of splits) {
      const scored = await scoreAll(await recordings(split))
      if (!scored.length) {
        report.push(`${split}: no recordings`)
        continue
      }
      const t = totals(scored.map((s) => s.m))
      next[split] = t
      failures.push(...gates(split, t, baseline[split]))
      const rows: Array<[string, Totals]> = [[`${split} total`, t], ...byCondition(scored)]
      if (split === "dev") rows.push(...scored.map(({ rec, m }) => [`  ${rec.meta.name}`, totals([m])] as [string, Totals]))
      report.push(table(rows))
    }
    if (UPDATE) {
      const write = baselineToWrite(baseline, next, failures)
      if (write) writeFileSync(BASELINE, JSON.stringify(write, null, 2) + "\n")
      report.push(write ? `Baseline written to ${BASELINE}.` : "Baseline not written: the gates below failed.")
    }
    if (REPORT) console.log(report.join("\n\n"))
    expect(failures).toEqual([])
  }, 600_000)

  // The eval is only worth something if it can fail: each broken version must trip a gate.
  describe("self-check: deliberately broken versions fail", async () => {
    const dev = await recordings("dev")
    const good = totals((await scoreAll(dev)).map((s) => s.m))

    it.each<[string, Partial<Tuning>]>([
      ["one unexplained word pauses (nCand 1)", { nCand: 1 }],
      ["every heard word counts as echo (ratio 0)", { ratio: 0 }],
      ["a turn ends after 300 ms of silence", { tEnd: 300, tAsr: 300 }],
    ])("%s", async (_, tuning) => {
      const bad = totals((await scoreAll(dev, tuning)).map((s) => s.m))
      expect(gates("dev", bad, good)).not.toEqual([])
    }, 600_000)

    it("an interruption never pauses (no interrupt words, nCand 99)", async () => {
      const saved = [...INTERRUPT_WORDS]
      INTERRUPT_WORDS.clear()
      try {
        const bad = totals((await scoreAll(dev, { nCand: 99 })).map((s) => s.m))
        expect(gates("dev", bad, good).map((f) => f.metric)).toContain("recall")
      } finally {
        saved.forEach((w) => INTERRUPT_WORDS.add(w))
      }
    }, 600_000)
  })
})
