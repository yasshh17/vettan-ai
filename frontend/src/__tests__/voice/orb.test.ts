// @vitest-environment node
import { describe, expect, it } from "vitest"
import { curveAt, follow, loudnessCurve, micLevel } from "@/lib/voice/orb"

const RATE = 22050

function sine(seconds: number, amp = 1) {
  const out = new Float32Array(Math.round(seconds * RATE))
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * 220 * i) / RATE)
  return out
}

describe("loudnessCurve", () => {
  it("is all zero for silence", () => {
    expect([...loudnessCurve(new Float32Array(RATE), RATE)].every((v) => v === 0)).toBe(true)
  })

  it("has one value per 20 ms, normalised so a steady tone reads about 1", () => {
    const curve = loudnessCurve(sine(1), RATE)
    expect(curve.length).toBe(50)
    for (const v of curve) expect(v).toBeGreaterThan(0.95)
  })

  it("keeps quiet and loud parts apart", () => {
    const samples = new Float32Array(RATE)
    samples.set(sine(0.5, 0.1), 0)
    samples.set(sine(0.5, 1), RATE / 2)
    const curve = loudnessCurve(samples, RATE)
    expect(curve[10]).toBeLessThan(0.15)
    expect(curve[40]).toBeGreaterThan(0.95)
  })
})

describe("curveAt", () => {
  const curve = Float32Array.from([0, 0.25, 0.5, 0.75, 1])

  it("reads the 20 ms window at the playhead", () => {
    expect(curveAt(curve, 0.045)).toBe(0.5)
    expect(curveAt(curve, 0.021)).toBe(0.25)
  })

  it("clamps before the start and past the end", () => {
    expect(curveAt(curve, -1)).toBe(0)
    expect(curveAt(curve, 99)).toBe(1)
  })
})

describe("micLevel", () => {
  it("is 0 at the room's noise floor and 1 well above it", () => {
    expect(micLevel(-60, -60)).toBe(0)
    expect(micLevel(-70, -60)).toBe(0)
    expect(micLevel(-20, -60)).toBe(1)
    const mid = micLevel(-42, -60)
    expect(mid).toBeGreaterThan(0)
    expect(mid).toBeLessThan(1)
  })
})

describe("follow", () => {
  it("rises faster than it falls", () => {
    const up = follow(0, 1)
    const down = 1 - follow(1, 0)
    expect(up).toBeGreaterThan(down)
    expect(up).toBeLessThanOrEqual(1)
  })

  it("settles below 0.05 within 300 ms of 60 fps after the voice stops", () => {
    let level = 1
    for (let i = 0; i < 18; i++) level = follow(level, 0)
    expect(level).toBeLessThan(0.05)
  })
})
