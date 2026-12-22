import { describe, expect, it } from "vitest"
import { DEFAULT_TIMING, SpeechGate, TurnDetector } from "@/lib/voice/turn-detector"

const { tEnd, tAsr, settle, grace } = DEFAULT_TIMING

function asrOnly() {
  return new TurnDetector()
}

function withMeter() {
  const d = new TurnDetector()
  d.useMeter = true
  return d
}

/** User speaks 0..1000 ms, the recognizer's final for it lands at 1300 ms. */
function spokeThenSilent(d: TurnDetector) {
  d.meter(0, "onset")
  d.result(400, false, true)
  d.meter(1000, "offset")
  d.result(1300, true, true)
}

describe("ASR-only mode", () => {
  it("B4: a 1.2 s pause plus up to 1 s of recognizer lag never ends the turn", () => {
    for (const lag of [0, 400, 800, 920, 1000]) {
      const d = asrOnly()
      d.result(0, true, true)
      const resumedAt = 1200 + lag
      expect(d.state(resumedAt - 1)).toBe("finalizing")
      d.result(resumedAt, false, true)
      expect(d.state(resumedAt)).toBe("finalizing")
    }
  })

  it("B4: boundaries around T_asr", () => {
    const d = asrOnly()
    d.result(0, true, true)
    expect(d.state(tAsr - 10)).toBe("finalizing")
    expect(d.state(tAsr)).toBe("committing")
    expect(d.state(tAsr + 10)).toBe("committing")
    expect(d.state(tAsr + grace)).toBe("send")
  })

  it("B5: a result at exactly the due instant counts for the user", () => {
    const d = asrOnly()
    d.result(0, true, true)
    d.result(tAsr, true, true)
    expect(d.state(tAsr + grace)).toBe("finalizing")
  })

  it("B5: a result inside the grace window cancels the commit", () => {
    const d = asrOnly()
    d.result(0, true, true)
    expect(d.state(tAsr + grace - 1)).toBe("committing")
    d.result(tAsr + grace - 1, true, true)
    expect(d.state(tAsr + grace)).toBe("finalizing")
  })

  it("B5: once a full quiet grace window has passed, the poll sends; an event processed first still wins", () => {
    const polledFirst = asrOnly()
    polledFirst.result(0, true, true)
    expect(polledFirst.state(tAsr + grace)).toBe("send")

    const eventFirst = asrOnly()
    eventFirst.result(0, true, true)
    eventFirst.result(tAsr + grace, true, true)
    expect(eventFirst.state(tAsr + grace)).toBe("finalizing")
  })

  it("is idle until there is text", () => {
    const d = asrOnly()
    d.result(0, false, false)
    expect(d.state(10_000)).toBe("idle")
  })
})

describe("meter mode", () => {
  it("B2: no end below T_end of measured silence", () => {
    for (const pause of [1000, 1200, tEnd - 10]) {
      const d = withMeter()
      spokeThenSilent(d)
      expect(d.state(1000 + pause - 1)).toBe("finalizing")
      d.meter(1000 + pause, "onset")
      expect(d.state(1000 + pause + 5000)).toBe("finalizing")
    }
  })

  it("B2: committing at T_end, and speech inside the grace window cancels it", () => {
    const d = withMeter()
    spokeThenSilent(d)
    expect(d.state(1000 + tEnd)).toBe("committing")
    d.meter(1000 + tEnd + 10, "onset")
    expect(d.state(1000 + tEnd + grace + 10)).toBe("finalizing")
  })

  it("B2: sends after T_end plus a quiet grace window", () => {
    const d = withMeter()
    spokeThenSilent(d)
    expect(d.state(1000 + tEnd + grace - 1)).toBe("committing")
    expect(d.state(1000 + tEnd + grace)).toBe("send")
  })

  it("B3: resumed speech cancels at the meter onset, whatever the recognizer's latency", () => {
    for (const latency of [0, 500, 1000]) {
      const d = withMeter()
      spokeThenSilent(d)
      d.meter(2200, "onset")
      expect(d.state(2200 + latency)).toBe("finalizing")
      d.result(2200 + latency, false, true)
      expect(d.state(2200 + latency + tEnd + grace)).toBe("finalizing")
    }
  })

  it("B6: a slow final arriving after T_end restarts the grace window and is included", () => {
    const d = withMeter()
    d.meter(0, "onset")
    d.result(900, false, true)
    d.meter(1000, "offset")
    expect(d.state(1000 + tEnd)).toBe("committing")
    d.result(1000 + tEnd + 50, true, true)
    expect(d.state(1000 + tEnd + grace)).toBe("committing")
    expect(d.state(1000 + tEnd + 50 + grace)).toBe("send")
  })

  it("B8: an interim that never finalizes is sent once it has settled", () => {
    const d = withMeter()
    d.meter(0, "onset")
    d.result(2000, false, true)
    d.meter(2100, "offset")
    const due = Math.max(2100 + tEnd, 2000 + settle)
    expect(d.state(due - 1)).toBe("finalizing")
    expect(d.state(due + grace)).toBe("send")
  })

  it("falls back to the ASR rule when the meter never heard this turn", () => {
    const d = withMeter()
    d.result(0, true, true)
    expect(d.state(tAsr - 1)).toBe("finalizing")
    expect(d.state(tAsr + grace)).toBe("send")
  })

  it("reset keeps an ongoing speech state", () => {
    const d = withMeter()
    d.meter(0, "onset")
    d.reset()
    d.result(100, true, true)
    d.result(4600, true, true)
    expect(d.state(5000)).toBe("finalizing")
    d.meter(5000, "offset")
    expect(d.state(5000 + tEnd + grace)).toBe("send")
  })
})

describe("cut-off (2026-12-22: 'compare to fission' sent as 'How does it prepare')", () => {
  /** The live log: the second sound ran 2.27 s past Chrome's last word. */
  function prepareLog() {
    const d = withMeter()
    d.meter(1826, "onset")
    d.result(2622, false, true, 1)
    d.meter(2667, "offset")
    d.meter(2946, "onset")
    d.result(3021, false, true, 3)
    d.result(3321, false, true, 4)
    d.result(3621, true, true, 4)
    d.meter(5887, "offset")
    return d
  }

  it("C1: the logged turn isn't sent; with no late words it is held", () => {
    const d = prepareLog()
    expect(d.state(7542)).not.toBe("send")
    expect(d.state(5887 + d.windowMs() - 10)).toBe("finalizing")
    expect(d.state(5887 + d.windowMs())).toBe("hold")
    expect(d.state(5887 + d.windowMs() + grace + 1000)).toBe("hold")
  })

  it("C2: late words clear the wait, and the turn ends on today's timing after them", () => {
    const d = prepareLog()
    d.result(7087, true, true, 6)
    expect(d.state(7088)).toBe("finalizing")
    expect(d.state(5887 + tEnd + grace)).toBe("send")
  })

  it("C3: a repeated final with the same words doesn't clear it", () => {
    const d = prepareLog()
    d.result(6500, true, true, 4)
    expect(d.state(5887 + d.windowMs())).toBe("hold")
  })

  it("C4: results up to 400 ms before the sound ends send as before", () => {
    const d = withMeter()
    d.meter(0, "onset")
    d.result(200, false, true, 1)
    d.result(600, true, true, 3)
    d.meter(1000, "offset")
    expect(d.state(1000 + tEnd + grace - 1)).not.toBe("send")
    expect(d.state(1000 + tEnd + grace)).toBe("send")
  })

  it("C5: a 900 ms tail adds no wait; a 1100 ms tail does", () => {
    for (const [end, expected] of [[1000, "send"], [1200, "hold"]] as const) {
      const d = withMeter()
      d.meter(0, "onset")
      d.result(100, true, true, 2)
      d.meter(end, "offset")
      expect(d.state(end + tEnd + grace)).toBe(expected)
    }
  })

  it("C6: a separate wordless sound after the question still sends as before", () => {
    const d = withMeter()
    d.meter(0, "onset")
    d.result(400, true, true, 3)
    d.meter(1000, "offset")
    d.meter(2000, "onset")
    d.meter(2700, "offset")
    expect(d.state(2700 + tEnd + grace)).toBe("send")
  })
})

describe("short sounds (2026-12-22 trial 3: 'What is solar power' never sent)", () => {
  type Ev = [number, () => void]
  /** Feeds events in time order up to t, then reads the state at t. */
  function timeline(d: TurnDetector, events: Ev[]) {
    const queue = [...events].sort((x, y) => x[0] - y[0])
    return (t: number) => {
      while (queue.length && queue[0][0] <= t) queue.shift()![1]()
      return d.state(t)
    }
  }

  it("K1: the logged sounds every ~0.5 s after the question no longer hold it back", () => {
    const d = withMeter()
    const sound = (on: number, off: number, peak: number): Ev[] => [
      [on, () => d.meter(on, "onset")],
      [off, () => d.meter(off, "offset", peak)],
    ]
    const bursts: [number, number, number][] = [
      [5473, 5633, -35], [6053, 6214, -34], [6574, 6794, -33], [7114, 7294, -30], [7613, 7773, -39],
      [7954, 8113, -36], [8153, 8534, -35], [9134, 9373, -34], [9634, 9814, -30], [10113, 10294, -31],
      [10594, 10774, -30], [11934, 12134, -39], [12434, 12594, -34],
    ]
    const at = timeline(d, [
      ...sound(2712, 4133, -21),
      [3200, () => d.result(3200, false, true, 2)],
      [4049, () => d.result(4049, false, true, 4)],
      ...sound(4834, 4994, -43),
      [4953, () => d.result(4953, true, true, 4)],
      ...bursts.flatMap(([on, off, peak]) => sound(on, off, peak)),
    ])
    expect(at(7700)).not.toBe("send")
    expect(at(7714 + grace)).toBe("send")
  })

  it("K2: a sound after the pause whose words arrive before the send still moves the end", () => {
    const d = withMeter()
    const at = timeline(d, [
      [-2000, () => d.meter(-2000, "onset")],
      [-1500, () => d.result(-1500, false, true, 2)],
      [-400, () => d.result(-400, false, true, 3)],
      [0, () => d.meter(0, "offset")],
      [0, () => d.result(0, true, true, 3)],
      [1000, () => d.meter(1000, "onset")],
      [1200, () => d.meter(1200, "offset")],
      [1800, () => d.meter(1800, "onset")],
      [2000, () => d.meter(2000, "offset")],
      [2500, () => d.result(2500, true, true, 5)],
    ])
    expect(at(2850)).not.toBe("send")
    expect(at(2000 + tEnd + grace - 1)).not.toBe("send")
    expect(at(2000 + tEnd + grace)).toBe("send")
  })
})

describe("speech gate", () => {
  it("opens after two loud frames, closes after the hangover, and follows the noise floor", () => {
    const g = new SpeechGate()
    let t = 0
    const push = (db: number) => g.push((t += 20), db)
    for (let i = 0; i < 60; i++) expect(push(-60).edge).toBeNull()
    expect(push(-30).edge).toBeNull()
    expect(push(-30).edge).toBe("onset")
    for (let i = 0; i < 7; i++) expect(push(-60).edge).toBeNull()
    expect(push(-60).edge).toBe("offset")
    for (let i = 0; i < 3000; i++) push(-40)
    expect(push(-38).loud).toBe(false)
  })
})

describe("speech gate start-up (2026-12-22: first frames measured at -180 or -73 dB)", () => {
  // Mostly above the gate's -55 dB minimum, as measured: median -50, p90 -45.
  const ROOM = [-50, -48, -52, -56]
  function gate() {
    const g = new SpeechGate()
    let t = 0
    const push = (db: number) => g.push((t += 20), db)
    const room = (ms: number) => {
      const edges: string[] = []
      for (let i = 0; i < ms / 20; i++) {
        const e = push(ROOM[i % ROOM.length]).edge
        if (e) edges.push(e)
      }
      return edges
    }
    return { g, push, room }
  }

  it("M1: a digital-silence first frame doesn't make the room read as speech", () => {
    const { push, room } = gate()
    expect(push(-180).edge).toBeNull()
    expect(room(10_000)).toEqual([])
  })

  it("M2: nor does a quiet ramp frame after it", () => {
    const { push, room } = gate()
    push(-180)
    push(-73)
    expect(room(10_000)).toEqual([])
  })

  it("M3: after the warm-up, speech opens within two frames and closes after the hangover", () => {
    const { push, room } = gate()
    push(-180)
    room(1000)
    expect(push(-30).edge).toBeNull()
    expect(push(-30).edge).toBe("onset")
    expect(room(400)).toEqual(["offset"])
  })

  it("M4: one silent frame mid-session leaves the floor where it was", () => {
    const { push, room } = gate()
    room(2000)
    push(-180)
    expect(room(10_000)).toEqual([])
  })

  it("M5: reset() warms up again", () => {
    const { g, push, room } = gate()
    room(2000)
    g.reset()
    push(-180)
    expect(room(10_000)).toEqual([])
  })

  const edgesOf = (push: (db: number) => { edge: string | null }, levels: number[]) =>
    levels.map((db) => push(db).edge).filter(Boolean)
  const steady = (db: number, ms: number) => Array<number>(ms / 20).fill(db)
  const ramp = (from: number, to: number, ms: number) =>
    Array.from({ length: ms / 20 }, (_, i) => from + ((to - from) * (i + 1)) / (ms / 20))

  it("M7 (run 1): the overshoot after the mic opens doesn't read as speech", () => {
    const { push, room } = gate()
    push(-180)
    expect(edgesOf(push, [...steady(-90, 200), ...steady(-36, 200), ...steady(-40, 200), ...ramp(-40, -50, 600)])).toEqual([])
    expect(room(10_000)).toEqual([])
  })

  it("M8 (run 3): nor does a slow two-second decay", () => {
    const { push, room } = gate()
    push(-180)
    expect(edgesOf(push, [...steady(-66, 200), ...ramp(-31, -50, 2000)])).toEqual([])
    expect(room(10_000)).toEqual([])
  })

  it("M9: a steady quiet stretch before the overshoot doesn't set the floor", () => {
    const { push, room } = gate()
    push(-180)
    expect(edgesOf(push, [...steady(-66, 400), ...steady(-31, 200), ...ramp(-31, -50, 1000)])).toEqual([])
    expect(room(10_000)).toEqual([])
  })

  it("M10: a level that never steadies still settles by 3 s, and speech then opens the gate", () => {
    const { push } = gate()
    const swinging = Array.from({ length: 10 }, (_, i) => steady(i % 2 ? -60 : -40, 300)).flat()
    expect(edgesOf(push, swinging)).toEqual([])
    expect(push(-20).edge).toBeNull()
    expect(push(-20).edge).toBe("onset")
  })

  it("M11: speech before the gate has settled is not an onset", () => {
    const { push, room } = gate()
    push(-180)
    room(500)
    expect(edgesOf(push, steady(-20, 200))).toEqual([])
  })
})

describe("fix 1: a pause keeps the speech that caused it", () => {
  // Offsets from the 2026-12-21 retest log, in ms after your speech segment began (175,367).
  function spokeOverAnswer(keepRecentSpeech: boolean) {
    const d = withMeter()
    d.meter(0, "onset")
    d.result(665, false, true)
    d.meter(2300, "offset")
    d.reset(2366, { keepRecentSpeech })
    d.result(2366, false, true)
    d.result(3375, true, true)
    return d
  }

  it("ends the held turn T_end + grace after your speech ended, not on the recognizer-only timer", () => {
    const d = spokeOverAnswer(true)
    expect(d.state(2300 + tEnd + grace - 1)).not.toBe("send")
    expect(d.state(2300 + tEnd + grace)).toBe("send")
  })

  it("other resets still fall back to the recognizer-only timer", () => {
    const d = spokeOverAnswer(false)
    expect(d.state(2300 + tEnd + grace)).toBe("finalizing")
    expect(d.state(3375 + DEFAULT_TIMING.tAsr + grace)).toBe("send")
  })

  it("test 1: replayed in time order with the retest's three noise bursts, the turn ends at 3950", () => {
    const d = spokeOverAnswer(true)
    const bursts: Array<[number, "onset" | "offset"]> = [
      [3978, "onset"], [4158, "offset"], [5758, "onset"], [5919, "offset"], [7158, "onset"], [7558, "offset"],
    ]
    let sentAt: number | null = null
    for (let t = 3400; t <= 9000 && sentAt === null; t += 20) {
      while (bursts.length && bursts[0][0] <= t) {
        const [at, edge] = bursts.shift()!
        d.meter(at, edge)
      }
      if (d.state(t) === "send") sentAt = t
    }
    expect(sentAt).toBe(3960)
  })
})

describe("fix 2: noise segments and uncertain sound", () => {
  /** Speech that already ended at 0 with a final result, so the plain end is due at tEnd. */
  function afterSpeech() {
    const d = withMeter()
    d.meter(-2000, "onset")
    d.result(-1500, false, true)
    d.result(-400, false, true)
    d.meter(0, "offset")
    d.result(0, true, true)
    return d
  }

  it("test 5: a wordless burst delays the end by at most W + grace and doesn't restart the silence timer", () => {
    const d = afterSpeech()
    d.meter(1000, "onset")
    d.meter(1200, "offset")
    expect(d.state(tEnd + grace)).not.toBe("send")
    expect(d.state(1200 + d.windowMs() + grace - 1)).not.toBe("send")
    expect(d.state(1200 + d.windowMs() + grace)).toBe("send")
  })

  it("test 5: a wordless burst doesn't switch recognizer-only timing to meter timing", () => {
    const d = withMeter()
    d.result(0, true, true)
    d.meter(300, "onset")
    d.meter(400, "offset")
    expect(d.state(2100)).not.toBe("send")
    expect(d.state(DEFAULT_TIMING.tAsr + grace)).toBe("send")
  })

  it("test 6: of bursts 1.6 s apart, only the one starting inside the pause holds the turn", () => {
    const d = afterSpeech()
    const w = d.windowMs()
    d.meter(1000, "onset")
    d.meter(1200, "offset")
    expect(d.state(2599)).not.toBe("send")
    d.meter(2600, "onset")
    expect(d.state(1200 + w)).not.toBe("send")
    d.meter(2800, "offset")
    expect(d.state(1200 + w + grace - 1)).not.toBe("send")
    expect(d.state(1200 + w + grace)).toBe("send")
  })

  it("test 2: a short resumed word whose result arrives 1.4 s later is kept in the turn", () => {
    const d = afterSpeech()
    d.meter(1200, "onset")
    d.meter(1600, "offset")
    expect(d.state(2599)).not.toBe("send")
    d.result(1200 + 1400, true, true)
    expect(d.state(1600 + tEnd + grace - 1)).not.toBe("send")
    expect(d.state(1600 + tEnd + grace)).toBe("send")
  })

  it("test 2: W adapts to a slow recognizer, so a 2.0 s and a 2.9 s lag are still kept", () => {
    const d = afterSpeech()
    d.meter(500, "onset")
    d.result(2000, false, true)
    d.meter(2400, "offset")
    expect(d.windowMs()).toBe(3000)
    for (const lag of [2000, 2900]) {
      const start = lag === 2000 ? 10_000 : 20_000
      d.meter(start - 1600, "onset")
      d.result(start - 1300, true, true)
      d.meter(start - 1000, "offset")
      d.meter(start, "onset")
      d.meter(start + 400, "offset")
      expect(d.state(start + lag - 1)).not.toBe("send")
      d.result(start + lag, true, true)
      expect(d.state(start + lag + 1)).not.toBe("send")
    }
  })

  it("a burst while the recognizer wasn't capturing counts as speech", () => {
    const d = afterSpeech()
    d.meter(1000, "onset")
    d.capturing(1100, false)
    d.meter(1200, "offset")
    d.capturing(1400, true)
    expect(d.state(1200 + tEnd + grace - 1)).not.toBe("send")
    expect(d.state(1200 + tEnd + grace)).toBe("send")
  })

  it("test 14: a sound longer than 600 ms counts as speech", () => {
    const d = afterSpeech()
    d.meter(500, "onset")
    d.meter(1300, "offset")
    expect(d.state(1300 + tEnd + grace - 1)).not.toBe("send")
    expect(d.state(1300 + tEnd + grace)).toBe("send")
  })

  it("U1: sound with no recognition result for 8 s holds the turn instead of ending it", () => {
    const d = afterSpeech()
    d.meter(500, "onset")
    expect(d.state(DEFAULT_TIMING.holdMs - 1)).toBe("finalizing")
    expect(d.state(DEFAULT_TIMING.holdMs)).toBe("hold")
    expect(d.state(20_000)).toBe("hold")
  })

  it("U1: holds whether or not the recognizer says it is capturing", () => {
    const d = afterSpeech()
    d.capturing(100, false)
    d.meter(500, "onset")
    expect(d.state(DEFAULT_TIMING.holdMs)).toBe("hold")
  })

  it("test 9: sound with no text holds nothing", () => {
    const d = withMeter()
    d.meter(0, "onset")
    expect(d.state(20_000)).toBe("idle")
  })

  it("reports each segment's verdict", () => {
    const d = afterSpeech()
    const verdicts: string[] = []
    d.onVerdict = (v) => verdicts.push(`${v.verdict}:${v.reason}`)
    d.meter(1000, "onset")
    d.meter(1200, "offset")
    d.state(1200 + d.windowMs() + 1)
    d.meter(5000, "onset")
    d.meter(6000, "offset")
    expect(verdicts).toEqual(["noise:no-result", "speech:long"])
  })
})

describe("rev 8: quiet sounds", () => {
  const { quietDb, holdMs } = DEFAULT_TIMING
  /** A question at -12 dB that ended at 0 with a final result. */
  function afterQuestion() {
    const d = withMeter()
    d.meter(-2000, "onset")
    d.result(-1500, false, true)
    d.result(-400, false, true)
    d.meter(0, "offset", -12)
    d.result(0, true, true)
    return d
  }

  it("D1: a sound 20 dB or more below the question is noise at once and doesn't move the end", () => {
    const d = afterQuestion()
    const verdicts: string[] = []
    d.onVerdict = (v) => verdicts.push(`${v.verdict}:${v.reason}`)
    const due = d.dueAt()
    d.meter(800, "onset")
    d.meter(1000, "offset", -12 - quietDb)
    expect(verdicts).toEqual(["noise:quiet"])
    expect(d.dueAt()).toBe(due)
    expect(d.state(tEnd + grace)).toBe("send")
  })

  it("D2: a wordless sound only 15 dB below still waits for its window", () => {
    const d = afterQuestion()
    d.meter(800, "onset")
    d.meter(1000, "offset", -27)
    expect(d.state(tEnd + grace)).not.toBe("send")
    expect(d.state(1000 + d.windowMs() + grace)).toBe("send")
  })

  it("D3: with no speech level in the turn yet, a quiet sound waits as before", () => {
    const d = withMeter()
    d.result(0, true, true)
    d.meter(300, "onset")
    d.meter(400, "offset", -60)
    expect(d.speechLevel()).toBeNull()
    expect(d.state(400 + d.windowMs() - 1)).not.toBe("send")
  })

  it("D4: words then continuing sound at speech level with no results still holds", () => {
    const d = withMeter()
    d.meter(0, "onset")
    d.result(300, false, true)
    expect(d.state(holdMs + 400)).toBe("hold")
  })

  it("the speech level ignores sounds whose words were only echo, and resets with the turn", () => {
    const d = withMeter()
    d.meter(0, "onset")
    d.result(300, false, false)
    d.meter(1000, "offset", -10)
    expect(d.speechLevel()).toBeNull()
    const q = afterQuestion()
    expect(q.speechLevel()).toBe(-12)
    q.reset(10_000)
    expect(q.speechLevel()).toBeNull()
  })
})
