export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/%/g, " percent ")
    .replace(/[^\p{L}\p{N}'\s]/gu, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^'+|'+$/g, ""))
    .filter(Boolean)
}

function levenshtein(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const next = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = row[j]
      row[j] = next
    }
  }
  return row[b.length]
}

export function similarity(a: string, b: string): number {
  if (a === b) return 1
  return 1 - levenshtein(a, b) / Math.max(a.length, b.length)
}

const NUMBER_WORDS = new Set([
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
  "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty", "thirty",
  "forty", "fifty", "sixty", "seventy", "eighty", "ninety", "hundred", "thousand", "million", "billion",
])
const isNumber = (t: string) => /^\d+$/.test(t) || NUMBER_WORDS.has(t)

// The recognizer writes numbers as digits however they were spoken, and often mishears a digit.
// Short words match only exactly: "there" scores 0.6 against "the", enough to hide a user's words.
function fitsToken(a: string, b: string, ratio: number): boolean {
  if (isNumber(a) && isNumber(b)) return true
  if (Math.min(a.length, b.length) <= 3) return a === b
  return similarity(a, b) >= ratio
}

/** In-order fuzzy matches between what was heard and what was spoken (an LCS). */
export function align(heard: string[], spoken: string[], ratio: number): Array<[number, number]> {
  const n = heard.length
  const m = spoken.length
  const fits = (i: number, j: number) => fitsToken(heard[i], spoken[j], ratio)
  const dp = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = fits(i, j) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const pairs: Array<[number, number]> = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (fits(i, j) && dp[i][j] === dp[i + 1][j + 1] + 1) {
      pairs.push([i, j])
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++
    } else {
      j++
    }
  }
  return pairs
}

const EDGE_RATIO = 0.34
// Real misheard gaps scored 0.33 in the lab; a user's words in a gap scored 0.18-0.20 live.
const BRIDGE_RATIO = 0.3
const SPLIT_RATIO = 0.6

/** Two matches join one run only if the words skipped between them look like a mishearing. */
function canBridge(heard: string[], spoken: string[], last: [number, number], next: [number, number]): boolean {
  const skippedHeard = next[0] - last[0] - 1
  const skippedSpoken = next[1] - last[1] - 1
  if (skippedHeard > 3 || skippedSpoken > 3) return false
  if (skippedHeard === 0) return true
  if (skippedSpoken === 0 || skippedHeard > skippedSpoken + 1) return false
  const skipped = heard.slice(last[0] + 1, next[0])
  // Short function words are misheard for each other ("a" for "the") and score nothing as text.
  const shortSwap = skippedHeard <= skippedSpoken && skipped.every((t) => t.length <= 3 && !INTERRUPT_WORDS.has(t))
  return shortSwap || similarity(skipped.join(""), spoken.slice(last[1] + 1, next[1]).join("")) >= BRIDGE_RATIO
}

const closeInLength = (a: string, b: string) => Math.abs(a.length - b.length) <= 0.4 * b.length

/**
 * Chrome splits an unusual word into pieces ("derax and rossib" for "daraxonrasib") and merges
 * short ones. Each piece is shorter than the word, so an echo word plus a user's word never qualifies.
 */
function maskSplitsAndMerges(heard: string[], spoken: string[], mask: boolean[], ratio: number) {
  for (let i = 0; i < heard.length; i++) {
    if (mask[i]) continue
    for (let span = 3; span >= 2; span--) {
      const pieces = heard.slice(i, i + span)
      if (pieces.length < span) continue
      const joined = pieces.join("")
      const fits = spoken.some(
        (w) => joined === w || (w.length >= 7 && closeInLength(joined, w) && pieces.every((p) => p.length <= 0.8 * w.length) &&
          similarity(joined, w) >= ratio)
      )
      if (fits) {
        for (let k = 0; k < span; k++) mask[i + k] = true
        break
      }
    }
    if (mask[i]) continue
    for (let j = 0; j + 1 < spoken.length; j++) {
      const joined = spoken[j] + spoken[j + 1]
      const longest = Math.max(spoken[j].length, spoken[j + 1].length)
      const close = heard[i].length >= 4 && longest < 0.8 * heard[i].length && closeInLength(heard[i], joined) &&
        similarity(heard[i], joined) >= ratio
      if (heard[i] === joined || close) {
        mask[i] = true
        break
      }
    }
  }
}

/**
 * True where a heard token is explained as echo: part of a run of at least two in-order matches.
 * A lone match is kept as the user's, so "what about treatment costs" keeps "treatment", unless
 * it is the answer's next word after a run: then only the words inserted before it stay unexplained.
 */
export function echoMask(heard: string[], spoken: string[], ratio: number): boolean[] {
  const mask = new Array<boolean>(heard.length).fill(false)
  const pairs = align(heard, spoken, ratio)
  const matchedSpoken = new Set(pairs.map(([, j]) => j))
  const runs: Array<Array<[number, number]>> = []
  for (const pair of pairs) {
    const run = runs.at(-1)
    const last = run?.at(-1)
    if (run && last && canBridge(heard, spoken, last, pair)) run.push(pair)
    else runs.push([pair])
  }
  runs.forEach((run, k) => {
    const prev = runs[k - 1]
    if (run.length === 1 && prev && prev.length >= 2) {
      const [[h, w]] = run
      const [lastH, lastW] = prev[prev.length - 1]
      if (w - lastW - 1 <= 1 && h - lastH - 1 <= 3) mask[h] = true
    }
  })
  for (const run of runs) {
    if (run.length < 2) continue
    const [firstH, firstW] = run[0]
    const [lastH, lastW] = run[run.length - 1]
    for (let i = firstH; i <= lastH; i++) mask[i] = true
    // A misheard word at either end of the run is a substitution, if it still sounds similar.
    const before = firstH - 1
    if (before >= 0 && !mask[before] && firstW > 0 && !matchedSpoken.has(firstW - 1) &&
        similarity(heard[before], spoken[firstW - 1]) >= EDGE_RATIO) mask[before] = true
    const after = lastH + 1
    if (after < heard.length && !mask[after] && lastW + 1 < spoken.length && !matchedSpoken.has(lastW + 1) &&
        similarity(heard[after], spoken[lastW + 1]) >= EDGE_RATIO) mask[after] = true
  }
  maskSplitsAndMerges(heard, spoken, mask, SPLIT_RATIO)
  return mask
}

const COMMANDS = [
  "stop", "wait", "pause", "hold on", "hang on", "hey", "hello", "excuse me", "are you there",
  "can you hear me", "cancel", "no", "sorry", "um", "uh",
].map(tokenize)
const COMMAND_WORDS = new Set(COMMANDS.flat())
const RESUMES = ["continue", "go on", "keep going", "carry on", "resume"].map(tokenize)
const CANCELS = ["stop", "cancel", "never mind", "forget it"].map(tokenize)

export const INTERRUPT_WORDS = new Set(["stop", "wait", "pause", "hold", "hang", "hey", "hello", "excuse", "cancel", "no", "sorry"])

function keptIndices(tokens: string[], phrases: string[][]): number[] {
  const rest: number[] = []
  let i = 0
  while (i < tokens.length) {
    const hit = phrases
      .filter((p) => p.every((word, k) => tokens[i + k] === word))
      .sort((a, b) => b.length - a.length)[0]
    if (hit) i += hit.length
    else rest.push(i++)
  }
  return rest
}

const FILLERS = new Set(["um", "uh"])
// Never the last words of a real question, unlike "stop" or "no", so they can go from the end too.
const CALLS = ["hey", "hello", "excuse me", "are you there", "can you hear me", "sorry"].map(tokenize)

/** Commands only count at the start: "stop" in "how do I stop smoking" is part of the question. */
function questionIndices(tokens: string[]): number[] {
  let start = 0
  for (;;) {
    const hit = COMMANDS.find((p) => p.every((word, k) => tokens[start + k] === word))
    if (!hit) break
    start += hit.length
  }
  let end = tokens.length
  for (;;) {
    const hit = CALLS.find((p) => end - p.length >= start && p.every((word, k) => tokens[end - p.length + k] === word))
    if (!hit) break
    end -= hit.length
  }
  return tokens.flatMap((t, i) => (i >= start && i < end && !FILLERS.has(t) ? [i] : []))
}

function removePhrases(tokens: string[], phrases: string[][]): string[] {
  return keptIndices(tokens, phrases).map((i) => tokens[i])
}

/** True when the words are only cancel phrases, possibly with other command words around them. */
export function isCancel(text: string): boolean {
  const tokens = tokenize(text)
  if (removePhrases(tokens, CANCELS).length === tokens.length) return false
  return !removePhrases(removePhrases(tokens, CANCELS), COMMANDS).length
}

/** "resume" or "stop" when the words are only such phrases; null for anything else. */
export function commandOf(text: string): "resume" | "stop" | null {
  const tokens = tokenize(text)
  if (!tokens.length) return null
  if (!removePhrases(tokens, RESUMES).length) return "resume"
  if (!removePhrases(tokens, COMMANDS).length) return "stop"
  return null
}

/**
 * Stage-1 check while the answer plays. `tokens` is everything this recognition generation has
 * heard, as one stream, so a result's first word is judged with the previous result's words
 * around it. An interim last word is still changing and waits for the next update.
 */
export function freshUnexplained(
  tokens: string[],
  checked: number,
  lastIsFinal: boolean,
  spoken: string[],
  ratio: number
): { fresh: string[]; explained: boolean[]; checkedNow: number; from: number } {
  const from = Math.max(0, checked - 2)
  // Four words back reach the echo run that a lone in-order match continues.
  const context = Math.max(0, checked - 4)
  const end = lastIsFinal ? tokens.length : tokens.length - 1
  if (end <= checked || (tokens.length < 2 && !lastIsFinal)) return { fresh: [], explained: [], checkedNow: checked, from }
  const mask = echoMask(tokens.slice(context), spoken, ratio)
  const explained = tokens.slice(checked, end).map((_, k) => mask[checked - context + k])
  const fresh = tokens.slice(checked, end).filter((_, k) => !explained[k])
  return { fresh, explained, checkedNow: end, from }
}

/**
 * Unexplained words in a row, carried across updates: echo mishearings come one at a time between
 * matched words, while someone talking over the answer produces a run.
 */
export function unexplainedStreak(streak: number, explained: boolean[]): { streak: number; peak: number } {
  let peak = streak
  for (const ok of explained) {
    streak = ok ? 0 : streak + 1
    peak = Math.max(peak, streak)
  }
  return { streak, peak }
}

export interface WordAt {
  tok: string
  end: number
}

/** The same tokens as `tokenize`, each with the offset just past it in the original text. */
export function wordsWithOffsets(text: string): WordAt[] {
  const out: WordAt[] = []
  for (const m of text.matchAll(/%|[\p{L}\p{N}']+/gu)) {
    const end = (m.index ?? 0) + m[0].length
    for (const tok of tokenize(m[0] === "%" ? " % " : m[0])) out.push({ tok, end })
  }
  return out
}

/**
 * Where the echo has reached in the spoken text: the end of the most recent run of `minRun` or
 * more heard tokens that match consecutive words, within `radius` characters of `center`.
 * Ties between repeated phrases go to the one nearest `center`.
 */
export function locateEcho(
  heard: string[],
  words: WordAt[],
  center: number,
  radius: number,
  ratio: number,
  minRun = 3
): number | null {
  let best: { heardEnd: number; distance: number; end: number } | null = null
  for (let j = 0; j < words.length; j++) {
    if (Math.abs(words[j].end - center) > radius) continue
    for (let i = 0; i < heard.length; i++) {
      let k = 0
      while (i + k < heard.length && j + k < words.length && similarity(heard[i + k], words[j + k].tok) >= ratio) k++
      if (k < minRun) continue
      const end = words[j + k - 1].end
      const candidate = { heardEnd: i + k, distance: Math.abs(end - center), end }
      if (!best || candidate.heardEnd > best.heardEnd || (candidate.heardEnd === best.heardEnd && candidate.distance < best.distance)) {
        best = candidate
      }
    }
  }
  return best ? best.end : null
}

export interface EchoAnchor {
  chunk: number
  char: number
  audioTime: number
}

/**
 * The text the listener may be hearing echoed now. It spans both the linear estimate
 * (currentTime at the chunk's average rate) and the anchored one, so it is never narrower than
 * the linear window alone: a chunk's speaking rate varies, and its average includes pauses.
 */
export function echoWindow(o: {
  text: string
  prev: string
  chunk: number
  currentTime: number
  duration: number
  anchor: EchoAnchor | null
  backMs: number
  aheadMs: number
  maxDriftMs: number
}): { text: string; linear: number; anchored: number | null } {
  const len = o.text.length
  const cps = Number.isFinite(o.duration) && o.duration > 0 ? len / o.duration : 15
  const linear = Math.min(len, o.currentTime * cps)
  let anchored: number | null = null
  if (o.anchor && o.anchor.chunk === o.chunk) {
    const at = o.anchor.char + (o.currentTime - o.anchor.audioTime) * cps
    if (Math.abs(at - linear) <= (o.maxDriftMs / 1000) * cps) anchored = Math.min(len, at)
  }
  const lo = Math.min(linear, anchored ?? linear)
  const hi = Math.max(linear, anchored ?? linear)
  let start = lo - (o.backMs / 1000) * cps
  const end = Math.min(len, hi + (o.aheadMs / 1000) * cps)
  let prefix = ""
  if (start < 0 && o.prev) {
    prefix = o.prev.slice(Math.max(0, o.prev.length + Math.floor(start)))
    start = 0
  }
  const text = `${prefix} ${o.text.slice(Math.max(0, Math.floor(start)), Math.ceil(end))}`.trim()
  return { text, linear, anchored }
}

export function addsWords(sent: string, heard: string, ratio: number): boolean {
  const a = tokenize(sent)
  const b = tokenize(heard)
  return b.length > a.length && a.every((t, i) => similarity(t, b[i]) >= ratio)
}

// Chrome merges a word or two of the answer into an interruption, e.g. "per year hey are you there".
const RESIDUE_MAX = 2

export type InterruptOutcome = "echo" | "resume" | "stop" | "ask" | "ambiguous"

export interface Classified {
  outcome: InterruptOutcome
  user: string
  question: string
}

/**
 * "ask" needs both kinds of proof that someone is talking: `evidence`, speech the level meter heard
 * after playback stopped, and words that first arrived after the echo tail (`lateFrom` onward).
 * Echo keeps arriving for about a second after the pause, and a click or a cough can fill the meter.
 */
export function classifyInterrupt(input: {
  heard: string
  spoken: string
  evidence: boolean
  ratio: number
  lateFrom?: number
  minQuestionTokens?: number
  minLateTokens?: number
}): Classified {
  const tokens = tokenize(input.heard)
  const spoken = tokenize(input.spoken)
  const mask = echoMask(tokens, spoken, input.ratio)
  const userAt = tokens.flatMap((_, i) => (mask[i] ? [] : [i]))
  const user = userAt.map((i) => tokens[i])
  const userText = user.join(" ")
  if (!user.length) return { outcome: "echo", user: "", question: "" }
  if (!removePhrases(user, RESUMES).length) return { outcome: "resume", user: userText, question: "" }
  // Decisions ignore every command word; the question text keeps those after its first word.
  const contentAt = keptIndices(user, COMMANDS).map((k) => userAt[k])
  if (!contentAt.length) return { outcome: "stop", user: userText, question: "" }
  const questionText = questionIndices(user).map((k) => user[k]).join(" ")
  const inAnswer = new Set(spoken)
  const echoAt = (i: number) => !!mask[i] || (contentAt.includes(i) && inAnswer.has(tokens[i]))
  const strayEcho = (i: number) => echoAt(i) || echoAt(i - 1) || echoAt(i + 1)
  if (contentAt.length < user.length && contentAt.length <= RESIDUE_MAX && contentAt.every(strayEcho)) {
    return { outcome: "stop", user: userText, question: "" }
  }
  const lateFrom = input.lateFrom ?? tokens.length
  const late = tokens.filter((t, i) => i >= lateFrom && !mask[i] && !COMMAND_WORDS.has(t)).length
  if (contentAt.length >= (input.minQuestionTokens ?? 3) && input.evidence && late >= (input.minLateTokens ?? 2)) {
    return { outcome: "ask", user: userText, question: questionText }
  }
  return { outcome: "ambiguous", user: userText, question: questionText }
}
