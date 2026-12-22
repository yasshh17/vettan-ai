import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import type { Recording } from "./recording"
import type { Split } from "./score"

export const EVAL_DIR = path.resolve(__dirname, "../../../../evals/voice")
export const BASELINE = path.join(EVAL_DIR, "baseline.json")

const LOGIC = ["voice/echo-guard.ts", "voice/turn-detector.ts", "voice/voice-session.ts", "voice/speech-chunks.ts", "speech-text.ts"]

/** Which voice logic a recording was checked against; a later change makes fidelity unknowable. */
export function codeFingerprint(): string {
  const hash = createHash("sha256")
  for (const f of LOGIC) hash.update(readFileSync(path.resolve(__dirname, "../../../lib", f)))
  return hash.digest("hex").slice(0, 12)
}

// Outside the repo so agents working in it never come across the transcripts, and they're never published.
export function splitDir(split: Split): string {
  if (split === "dev") return path.join(EVAL_DIR, "dev")
  return process.env.VOICE_HOLDOUT_DIR || path.join(os.homedir(), "vettan-voice-holdout")
}

/** The holdout is scored by `npm run eval:voice` only, so agents running the tests never see its results. */
export function splitsToScore(): Split[] {
  return process.env.VOICE_EVAL_HOLDOUT ? ["dev", "holdout"] : ["dev"]
}

export function loadSplit(split: Split): Recording[] {
  const dir = splitDir(split)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")) as Recording)
}
