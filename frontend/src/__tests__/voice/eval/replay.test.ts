// The replay must reproduce a session's own decisions before it can be trusted on anything else.
import { afterEach, describe, expect, it, vi } from "vitest"
import { fromLog } from "./recording"
import { scriptedRecording } from "./scripted"
import { firstDivergence, replay } from "./replay"

afterEach(() => vi.useRealTimers())

describe("voice eval: replay fidelity", () => {
  it("a scripted session replays with exactly the decisions it made", async () => {
    const rec = await scriptedRecording()
    expect(rec.decisions.map((d) => d.kind)).toEqual(expect.arrayContaining(["send", "candidate", "classify"]))
    expect(rec.labels.map((l) => l.phrase)).toEqual(rec.script)
    const out = await replay(rec)
    expect(out.decisions.map((d) => [d.kind, d.key ?? ""])).toEqual(rec.decisions.map((d) => [d.kind, d.key ?? ""]))
    expect(out.divergedAt).toBeNull()
    expect(out.undelivered).toBe(0)
  })

  it("a result moved by 5 s is caught as a mismatch", async () => {
    const rec = await scriptedRecording()
    const hey = rec.inputs.findIndex((x) => x.type === "result" && x.text.endsWith("hey"))
    const inputs = rec.inputs.map((x, i) => (i >= hey && x.type === "result" ? { ...x, t: x.t + 5000 } : x))
    const out = await replay({ ...rec, inputs })
    expect(out.divergedAt).not.toBeNull()
  })

  it("firstDivergence compares kind, text and time", () => {
    const a = [{ t: 0, kind: "send" as const, key: "x" }]
    expect(firstDivergence(a, [{ t: 100, kind: "send", key: "x" }])).toBeNull()
    expect(firstDivergence(a, [{ t: 0, kind: "send", key: "y" }])).toBe(0)
    expect(firstDivergence(a, [{ t: 900, kind: "send", key: "x" }])).toBe(0)
    expect(firstDivergence(a, [])).toBe(0)
  })

  it("a faint sound the live gate opened for opens in the replay too", async () => {
    // 2026-12-22 say run: a 161 ms sound at -50 dB opened the live gate; a -60 dB rebuilt room hid it.
    const rec = fromLog(
      [
        { t: 0, kind: "open" },
        { t: 5, kind: "rec-start", gen: 1 },
        { t: 300, kind: "meter", on: true },
        { t: 1000, kind: "meter-edge", edge: "onset", db: -30, capturing: true },
        { t: 1800, kind: "meter-edge", edge: "offset", db: -61, capturing: true, peak: -20, ms: 800 },
        { t: 5000, kind: "meter-edge", edge: "onset", db: -50, capturing: true },
        { t: 5161, kind: "meter-edge", edge: "offset", db: -61, capturing: true, peak: -50, ms: 161 },
      ],
      { name: "faint", condition: "say" }
    )
    const out = await replay(rec)
    const edges = out.log.filter((e) => e.kind === "meter-edge").map((e) => [e.edge, Math.round(e.t)])
    expect(edges.slice(2)).toEqual([["onset", 5000], ["offset", 5161]].map(([k, t]) => [k, expect.closeTo(t as number, -2)]))
  })
})
