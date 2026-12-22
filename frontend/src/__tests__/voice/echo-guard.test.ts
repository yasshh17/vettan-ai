import { describe, expect, it } from "vitest"
import {
  align, classifyInterrupt, commandOf, echoMask, echoWindow, freshUnexplained, locateEcho, tokenize, unexplainedStreak, wordsWithOffsets,
} from "@/lib/voice/echo-guard"

const SPOKEN =
  "Cancer treatment in 2026 combines several approaches. Surgery remains the first option for many solid tumors that have not spread."
// lateFrom 0: every word arrived after the echo tail, as when someone keeps talking after the pause.
const classify = (heard: string, evidence: boolean, spoken = SPOKEN, lateFrom: number | null = 0) =>
  classifyInterrupt({ heard, spoken, evidence, ratio: 0.6, lateFrom: lateFrom ?? undefined })

describe("echo mask", () => {
  it("explains an exact echo of what was just spoken", () => {
    const heard = tokenize("surgery remains the first option for many solid tumors")
    expect(echoMask(heard, tokenize(SPOKEN), 0.6).every(Boolean)).toBe(true)
  })

  it("A6a: explains echo with recognition errors, including a misheard word at the end", () => {
    const heard = tokenize("sorcery remains a first auction")
    expect(echoMask(heard, tokenize(SPOKEN), 0.6)).toEqual([true, true, true, true, true])
  })

  it("keeps a lone word that also appears in the answer as the user's", () => {
    const heard = tokenize("what about treatment costs")
    expect(echoMask(heard, tokenize(SPOKEN), 0.6)).toEqual([false, false, false, false])
  })
})

describe("stage-1 check while speaking", () => {
  const spoken = tokenize(SPOKEN)
  const check = (heard: string, checked: number, final: boolean) =>
    freshUnexplained(tokenize(heard), checked, final, spoken, 0.6)

  it("waits for a second word before judging the first", () => {
    expect(check("surgery", 0, false)).toMatchObject({ fresh: [], checkedNow: 0 })
  })

  it("judges a new result's first word with the previous result's words around it", () => {
    let checked = check("approaches surgery remains", 0, false).checkedNow
    expect(checked).toBe(2)
    const next = check("approaches surgery remains the first", checked, false)
    expect(next.fresh).toEqual([])
    checked = next.checkedNow
    expect(check("approaches surgery remains the first option", checked, true).fresh).toEqual([])
  })

  it("leaves the still-changing interim last word for the next update", () => {
    expect(check("surgery remains the fir", 0, false)).toMatchObject({ fresh: [], checkedNow: 3 })
  })

  it("judges a lone final word, so a single 'stop' can interrupt", () => {
    expect(check("stop", 0, true).fresh).toEqual(["stop"])
  })

  it("flags user words that follow echo", () => {
    expect(check("surgery remains the first hey are you", 0, false).fresh).toEqual(["hey", "are"])
  })
})

describe("tuning from the voice lab", () => {
  it("numbers heard as digits match numbers spoken as words, and misheard digits still match", () => {
    const spoken = tokenize("a single course of immunotherapy can exceed one hundred thousand dollars in the United States")
    const heard = tokenize("of immunotherapy connects each 100 000 in the united states")
    expect(echoMask(heard, spoken, 0.6).every(Boolean)).toBe(true)
    expect(echoMask(tokenize("population of tokyo in 2016"), tokenize("population of Tokyo in 2026"), 0.6).every(Boolean)).toBe(true)
  })

  it("percent signs and the spoken word match", () => {
    expect(echoMask(tokenize("about 70 percent of teams"), tokenize("about 70% of teams"), 0.6).every(Boolean)).toBe(true)
  })

  it("an echo run bridges two misheard words in a row", () => {
    const heard = tokenize("descriptions email self check lines and ad variations")
    const spoken = tokenize("product descriptions, email subject lines and ad variations in seconds")
    expect(echoMask(heard, spoken, 0.6).every(Boolean)).toBe(true)
  })

  it("counts unexplained words in a row across updates and resets on an explained one", () => {
    expect(unexplainedStreak(0, [false])).toEqual({ streak: 1, peak: 1 })
    expect(unexplainedStreak(1, [false, false])).toEqual({ streak: 3, peak: 3 })
    expect(unexplainedStreak(2, [true, false])).toEqual({ streak: 1, peak: 2 })
  })
})

describe("commands", () => {
  it.each([
    ["continue", "resume"],
    ["go on", "resume"],
    ["keep going", "resume"],
    ["Hey, are you there?", "stop"],
    ["hold on", "stop"],
    ["what is fusion power", null],
  ])("%s -> %s", (text, expected) => {
    expect(commandOf(text)).toBe(expected)
  })
})

describe("interrupt classification", () => {
  it("A1: 'Hey, are you there?' stops without a question", () => {
    expect(classify("Hey, are you there?", true).outcome).toBe("stop")
    expect(classify("Hey, are you there?", false).outcome).toBe("stop")
  })

  it.each(["stop", "wait", "hold on", "no", "hang on"])("A3: '%s' stops", (word) => {
    expect(classify(word, false).outcome).toBe("stop")
  })

  it("A4: an overlapping question with evidence is asked, keeping the shared word", () => {
    expect(classify("what about treatment costs", true)).toMatchObject({
      outcome: "ask",
      question: "what about treatment costs",
    })
    expect(classify("wait which cancer drugs are cheapest", true)).toMatchObject({
      outcome: "ask",
      question: "which cancer drugs are cheapest",
    })
  })

  it.each(["how do i stop smoking", "is there no cure for this", "can they wait list me"])(
    "a command word inside a question stays: '%s'",
    (q) => {
      expect(classify(q, true)).toMatchObject({ outcome: "ask", question: q })
    }
  )

  it("strips commands at the start and fillers anywhere", () => {
    expect(classify("hey wait um what about uh fission", true).question).toBe("what about fission")
  })

  it("strips a call for attention after the question, but keeps a final 'stop'", () => {
    expect(classify("what about costs hey are you there", true, SPOKEN, 0).question).toBe("what about costs")
    expect(classify("how do i make it stop", true).question).toBe("how do i make it stop")
  })

  it("R2: without words that arrived after the echo tail, nothing is asked, even with meter evidence", () => {
    expect(classify("what about treatment costs", true, SPOKEN, null).outcome).toBe("ambiguous")
    expect(classify("patients waiting room lights on", true, SPOKEN, null).outcome).toBe("ambiguous")
  })

  it("R2: late command words alone don't count as late question words", () => {
    expect(classify("what about costs hey are you there", true, SPOKEN, 3).outcome).toBe("ambiguous")
    expect(classify("which drugs are cheapest in europe", true, SPOKEN, 3).outcome).toBe("ask")
  })

  describe("S (2026-12-22 say run): a command with one stray echo word is a plain stop", () => {
    const live = [
      [
        "where the new hey are you there",
        "itions, including temperatures exceeding 100 million kelvins, to create a plasma state where the nuclei can overcome their electrostatic repulsion and",
      ],
      [
        "of energy per year hey are you there",
        "such as deuterium and tritium, combine to form helium and a neutron, releasing approximately 17. 6 MeV of energy per reaction Source 3. Achieving this requires maintain",
      ],
      [
        "are you there uranium",
        "ce 1. Comparison with fission In contrast to fusion, fission involves splitting heavy atomic nuclei (like uranium-235) into lighter nuclei, releasing abou",
      ],
    ]
    it.each(live)("'%s' stops without a question", (heard, spoken) => {
      for (const evidence of [true, false]) {
        expect(classify(heard, evidence, spoken, null)).toMatchObject({ outcome: "stop", question: "" })
      }
    })

    it("words that aren't tied to the echo stay held", () => {
      const [, spoken] = live[1]
      expect(classify("hey are you there tesla stock", false, spoken, null).outcome).toBe("ambiguous")
      expect(classify("of energy per year hey are you there", false, "nothing in common with this", null).outcome).toBe(
        "ambiguous"
      )
    })

    it("three leftover words stay held even beside the echo", () => {
      const [, spoken] = live[1]
      expect(classify("of energy per year rates now hey are you there", false, spoken, null).outcome).toBe("ambiguous")
    })

    it("without a command phrase, a stray word keeps today's outcome", () => {
      const [, spoken] = live[1]
      expect(classify("of energy per year", false, spoken, null).outcome).toBe("ambiguous")
    })
  })

  it("A5: repeating the last spoken sentence word for word reads as echo (known limit)", () => {
    expect(classify("surgery remains the first option for many solid tumors", true).outcome).toBe("echo")
  })

  it("A6a: delayed or misheard echo never becomes a question", () => {
    expect(classify("sorcery remains a first auction", false).outcome).toBe("echo")
    expect(classify("sorcery remains a first auction", true).outcome).toBe("echo")
    const garbled = classify("the dog barked loudly", false)
    expect(garbled.outcome).toBe("ambiguous")
  })

  it("A6b: without post-pause evidence nothing is asked, however long the text", () => {
    expect(classify("what are the side effects of immunotherapy", false).outcome).toBe("ambiguous")
  })

  it("A6c: echo containing a command word at worst stops", () => {
    expect(classify("no", false).outcome).toBe("stop")
  })

  it("A10a: echo then user words asks only the user's part", () => {
    const spoken = "Most patients receive chemotherapy before surgery."
    expect(classify("patients receive chemotherapy hey wait what about costs", true, spoken)).toMatchObject({
      outcome: "ask",
      question: "what about costs",
    })
  })

  it("A10b: an echo run in the middle of the user's words is removed", () => {
    const spoken = "Today chemotherapy is often given before surgery."
    expect(classify("what about chemotherapy is costs", true, spoken)).toMatchObject({
      outcome: "ask",
      question: "what about costs",
    })
  })

  it("A10c: mixed text without evidence is held, not sent", () => {
    const spoken = "Most patients receive chemotherapy before surgery."
    expect(classify("patients receive chemotherapy hey wait what about costs", false, spoken)).toMatchObject({
      outcome: "ambiguous",
      question: "what about costs",
    })
  })

  it("a resume phrase resumes", () => {
    expect(classify("go on", false).outcome).toBe("resume")
  })

  it("a two-word question is held even with evidence", () => {
    expect(classify("inflation rates", true).outcome).toBe("ambiguous")
  })
})

describe("rev 6: where the audio has reached", () => {
  const CHUNK =
    "Key developments include the OPTIMA trial's findings on breast cancer treatment, the introduction of bispecific antibodies, and the expansion of CAR-T therapies into solid tumors."
  const words = wordsWithOffsets(CHUNK)
  const endOf = (word: string, nth = 0) => {
    let at = -1
    for (let i = 0; i <= nth; i++) at = CHUNK.indexOf(word, at + 1)
    return at + word.length
  }
  const locate = (heard: string, center: number, radius = 200) => locateEcho(tokenize(heard), words, center, radius, 0.6)

  it("splits words the way tokenize does, with their end offsets", () => {
    expect(words.map((w) => w.tok)).toEqual(tokenize(CHUNK))
    expect(words.find((w) => w.tok === "bispecific")?.end).toBe(endOf("bispecific"))
  })

  it("P3: finds the last run of three or more in-order matches", () => {
    expect(locate("findings on breast cancer treatment the introduction of", 60)).toBe(endOf("of", 0))
  })

  it("P3: ignores a run of two", () => {
    expect(locate("hello there cancer treatment goodbye now", 60)).toBeNull()
  })

  it("P3: ignores a run outside the search radius", () => {
    expect(locate("the expansion of", 0, 40)).toBeNull()
    expect(locate("the expansion of", 140, 40)).toBe(endOf("of", 1))
  })

  it("P3: picks the repeat nearest the estimate", () => {
    const text = "cancer treatment options are many. later on, cancer treatment options grew."
    const w = wordsWithOffsets(text)
    const first = text.indexOf("options") + "options".length
    const second = text.lastIndexOf("options") + "options".length
    expect(locateEcho(tokenize("cancer treatment options"), w, 10, 200, 0.6)).toBe(first)
    expect(locateEcho(tokenize("cancer treatment options"), w, 70, 200, 0.6)).toBe(second)
  })

  it("P3: tolerates a mishearing by anchoring on the words before it", () => {
    expect(locate("breast cancer treatment the introduction of bisc pacific", 100)).toBe(endOf("of", 0))
  })

  const base = { text: CHUNK, prev: "", chunk: 1, duration: CHUNK.length / 15, backMs: 6000, aheadMs: 2000, maxDriftMs: 20000 }

  it("P4: without an anchor the window is today's linear one, widened ahead", () => {
    const w = echoWindow({ ...base, currentTime: 2, anchor: null })
    expect(w.linear).toBe(30)
    expect(w.anchored).toBeNull()
    expect(w.text).toBe(CHUNK.slice(0, 60))
  })

  it("P4: an anchor ahead of the linear estimate widens the window to cover it", () => {
    const w = echoWindow({ ...base, currentTime: 2, anchor: { chunk: 1, char: 100, audioTime: 1.5 } })
    expect(w.anchored).toBe(107.5)
    expect(w.text).toBe(CHUNK.slice(0, 138))
  })

  it("P4: an anchor from another chunk is ignored", () => {
    expect(echoWindow({ ...base, currentTime: 2, anchor: { chunk: 0, char: 100, audioTime: 1.5 } }).anchored).toBeNull()
  })

  it("P4: an anchor more than 20 s away from the linear estimate is ignored", () => {
    const long = { ...base, text: CHUNK.repeat(4), duration: (CHUNK.length * 4) / 15 }
    expect(echoWindow({ ...long, currentTime: 1, anchor: { chunk: 1, char: 400, audioTime: 1 } }).anchored).toBeNull()
  })

  it("P4: after a 1 s rewind the window still covers the rewound text", () => {
    const anchor = { chunk: 1, char: 100, audioTime: 6 }
    const w = echoWindow({ ...base, currentTime: 5, anchor })
    expect(w.anchored).toBe(85)
    expect(w.text).toContain("introduction of")
  })

  it("P4: the window never gets narrower than the linear one", () => {
    const anchor = { chunk: 1, char: 10, audioTime: 1 }
    const w = echoWindow({ ...base, currentTime: 8, anchor })
    const plain = echoWindow({ ...base, currentTime: 8, anchor: null })
    expect(w.text.length).toBeGreaterThanOrEqual(plain.text.length)
    expect(w.text).toContain(plain.text)
  })
})

describe("rev 7: split words and bridging", () => {
  const mask = (heard: string, spoken: string) => echoMask(tokenize(heard), tokenize(spoken), 0.6)
  const unexplainedOf = (heard: string, spoken: string) => {
    const h = tokenize(heard)
    const m = echoMask(h, tokenize(spoken), 0.6)
    return h.filter((_, i) => !m[i])
  }

  it.each([
    ["the fda approved derax and rossib for ras", "The FDA approved daraxonrasib for RAS inhibition in pancreatic cancer"],
    ["the fda approved derex on rasib for ras", "The FDA approved daraxonrasib for RAS inhibition in pancreatic cancer"],
    ["breast cancer zip alertin nib for egfr", "for ESR1-mutated breast cancer Zipalertinib for EGFR exon 20 insertion"],
    ["the introduction of bisc pacific antibodies", "the introduction of bispecific antibodies, and the expansion"],
  ])("S1 (2026-12-22): a word Chrome split into pieces is echo: %s", (heard, spoken) => {
    expect(mask(heard, spoken).every(Boolean)).toBe(true)
  })

  it("S1: a whole echo word plus one of your words never passes as a split", () => {
    expect(unexplainedOf("bispecific yes", "the introduction of bispecific antibodies")).toContain("yes")
    expect(mask("best specific", "the introduction of bispecific antibodies").every(Boolean)).toBe(true)
  })

  it("S6 (retest replay): 'and web 3' for 'in Web3', judged update by update as live, makes no run of three", () => {
    const spoken = tokenize("Source 1). The role of AIN technology in Web3 development Infinity Ground (AIN) is emerging as a next")
    const updates = [
      "the role of ain technology and",
      "the role of ain technology and web",
      "the role of ain technology and web 3",
      "the role of ain technology and web 3 devel",
      "the role of ain technology and web 3 develop",
      "the role of ain technology and web 3 development infinity",
    ]
    let checked = tokenize("the role of ain technology").length
    let streak = 0
    let peak = 0
    for (const text of updates) {
      const tokens = tokenize(text)
      const r = freshUnexplained(tokens, checked, false, spoken, 0.6)
      const st = unexplainedStreak(streak, r.explained)
      streak = st.streak
      peak = Math.max(peak, st.peak)
      checked = r.checkedNow
    }
    expect(peak).toBeLessThan(3)
    expect(mask("in web3 development", "in web 3 development").every(Boolean)).toBe(true)
  })

  it("S2: a word Chrome merged from two is echo", () => {
    expect(mask("most patients everyday rely on", "most patients every day rely on").every(Boolean)).toBe(true)
  })

  it("S3: your words don't join into an answer word by chance, and a split span is at most 3 tokens", () => {
    expect(unexplainedOf("what about", "whatsoever the results")).toEqual(["what", "about"])
    expect(unexplainedOf("the fda approved da rax on ra sib for", "The FDA approved daraxonrasib for RAS").length).toBeGreaterThan(0)
  })

  it("G1 (2026-12-22 trial 1): 'are you there' between two echo matches stays yours, judged update by update as live", () => {
    const spoken = tokenize(
      "elopments include the OPTIMA trial's findings on breast cancer treatment, the introduction of bispecific antibodies, and the expansion of CAR-T the"
    )
    const updates = [
      "breast cancer treatment the introduction of best specific are",
      "breast cancer treatment the introduction of best specific are you",
      "breast cancer treatment the introduction of best specific are you there",
      "breast cancer treatment the introduction of best specific are you there and",
      "breast cancer treatment the introduction of best specific are you there and the",
    ]
    let checked = tokenize("breast cancer treatment the introduction of best specific").length
    const verdicts: Record<string, boolean> = {}
    for (const text of updates) {
      const tokens = tokenize(text)
      const r = freshUnexplained(tokens, checked, false, spoken, 0.6)
      tokens.slice(checked, r.checkedNow).forEach((t, k) => (verdicts[t] = r.explained[k]))
      checked = r.checkedNow
    }
    expect(verdicts).toMatchObject({ are: false, you: false, there: false })
  })

  it("G2: words inserted between two consecutive answer words are never bridged", () => {
    const left = unexplainedOf("cancer what about treatment options", "cancer treatment options for adults")
    expect(left).toEqual(expect.arrayContaining(["what", "about"]))
    expect(left).not.toContain("treatment")
  })

  it("G3: real misheard gaps from the lab still bridge", () => {
    expect(mask("descriptions email self check lines and ad variations", "product descriptions, email subject lines and ad variations in seconds").every(Boolean)).toBe(true)
  })

  it("G4: short words match only exactly; numbers still match each other", () => {
    expect(align(["there"], ["the"], 0.6)).toEqual([])
    expect(align(["an"], ["and"], 0.6)).toEqual([])
    expect(align(["the"], ["the"], 0.6)).toEqual([[0, 0]])
    expect(align(["2016"], ["2026"], 0.6)).toEqual([[0, 0]])
    expect(align(["treatmant"], ["treatment"], 0.6)).toEqual([[0, 0]])
  })
})

describe("rev 8: an in-order echo word ends a run", () => {
  const answer = "dual-targeting CAR-T cells and EchoBack CAR-T cells, which can be activated using focused ultrasound to improve efficacy (Source 1, Source 4). FDA approvals for targeted therapies: The FDA approved daraxonrasib for RAS inhibition in pancreatic cancer"
  const spoken = tokenize(answer)
  // Live updates end in a still-changing word, which waits for the next update.
  const replay = (judged: string, updates: string[]) => {
    let checked = tokenize(judged).length
    let streak = 0
    let peak = 0
    const verdicts: Record<string, boolean> = {}
    for (const text of updates) {
      const tokens = tokenize(text)
      const r = freshUnexplained(tokens, checked, false, spoken, 0.6)
      tokens.slice(checked, r.checkedNow).forEach((t, k) => (verdicts[t] = r.explained[k]))
      const st = unexplainedStreak(streak, r.explained)
      streak = st.streak
      peak = Math.max(peak, st.peak)
      checked = r.checkedNow
    }
    return { peak, verdicts }
  }
  const base = "dual targeting car t cells and echo back car t cells"

  it("E1 (2026-12-22, 77 s): 'which can kind of be activated' makes no run of three", () => {
    const { peak, verdicts } = replay(base, [
      `${base} which`, `${base} which can`, `${base} which can kind`, `${base} which can kind of`,
      `${base} which can kind of be`, `${base} which can kind of be activ`,
    ])
    expect(peak).toBeLessThan(3)
    expect(verdicts).toMatchObject({ kind: false, of: false, be: true })
  })

  it("E2 (2026-12-22, 88 s): 'directson racism for ras' makes no run of three", () => {
    const pre = "fda approvals for targeted therapies the fda approved"
    const { peak } = replay(pre, [
      `${pre} direct`, `${pre} directs`, `${pre} directson`, `${pre} directson rac`, `${pre} directson racism`,
      `${pre} directson racism for`, `${pre} directson racism for ras`,
    ])
    expect(peak).toBeLessThan(3)
  })

  it("E3: three words inserted between consecutive answer words are still a run of three", () => {
    const { peak, verdicts } = replay(base, [
      `${base} which can are`, `${base} which can are you`, `${base} which can are you there`,
      `${base} which can are you there be`, `${base} which can are you there be activ`,
    ])
    expect(peak).toBeGreaterThanOrEqual(3)
    expect(verdicts).toMatchObject({ are: false, you: false, there: false })
  })

  it("E4 (stated trade-off): two non-command words followed by the answer's next word don't pause", () => {
    const { peak, verdicts } = replay(base, [
      `${base} which can okay`, `${base} which can okay thanks`, `${base} which can okay thanks be`,
      `${base} which can okay thanks be activ`,
    ])
    expect(peak).toBe(2)
    expect(verdicts).toMatchObject({ okay: false, thanks: false })
  })
})
