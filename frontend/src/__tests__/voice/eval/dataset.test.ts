import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { EVAL_DIR, loadSplit, splitDir, splitsToScore } from "./dataset"

const saved = { dir: process.env.VOICE_HOLDOUT_DIR, holdout: process.env.VOICE_EVAL_HOLDOUT }

afterEach(() => {
  if (saved.dir === undefined) delete process.env.VOICE_HOLDOUT_DIR
  else process.env.VOICE_HOLDOUT_DIR = saved.dir
  if (saved.holdout === undefined) delete process.env.VOICE_EVAL_HOLDOUT
  else process.env.VOICE_EVAL_HOLDOUT = saved.holdout
})

describe("where each split lives", () => {
  it("keeps dev recordings in the repo", () => {
    expect(splitDir("dev")).toBe(path.join(EVAL_DIR, "dev"))
  })

  it("keeps the holdout outside the repo, in the home folder by default", () => {
    delete process.env.VOICE_HOLDOUT_DIR
    expect(splitDir("holdout")).toBe(path.join(os.homedir(), "vettan-voice-holdout"))
    expect(path.relative(path.resolve(EVAL_DIR, "../../.."), splitDir("holdout")).startsWith("..")).toBe(true)
  })

  it("reads the holdout from VOICE_HOLDOUT_DIR when set", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "voice-holdout-"))
    try {
      writeFileSync(path.join(dir, "a.json"), JSON.stringify({ meta: { name: "a" } }))
      writeFileSync(path.join(dir, "notes.txt"), "not a recording")
      process.env.VOICE_HOLDOUT_DIR = dir
      expect(splitDir("holdout")).toBe(dir)
      expect(loadSplit("holdout").map((r) => r.meta.name)).toEqual(["a"])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("scores the holdout only when asked, so a plain npm test never shows its results", () => {
    delete process.env.VOICE_EVAL_HOLDOUT
    expect(splitsToScore()).toEqual(["dev"])
    process.env.VOICE_EVAL_HOLDOUT = "1"
    expect(splitsToScore()).toEqual(["dev", "holdout"])
  })

  it("has no holdout recordings when the folder is absent, as in CI", () => {
    process.env.VOICE_HOLDOUT_DIR = path.join(os.tmpdir(), "voice-holdout-missing-" + process.pid)
    expect(loadSplit("holdout")).toEqual([])
  })
})
