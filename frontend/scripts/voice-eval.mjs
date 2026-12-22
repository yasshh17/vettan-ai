#!/usr/bin/env node
// npm run eval:voice [-- --update-baseline]
// npm run eval:voice:import -- <file> --name <n> --split dev|holdout --condition speakers|headphones|say
//   [--script evals/voice/scripts/<s>.txt] [--blank "<phrase>"]... [--lab] [--force]
import { spawnSync } from "node:child_process"

const [mode, ...args] = process.argv.slice(2)
const env = { ...process.env }
let file = "src/__tests__/voice/eval/eval.test.ts"

if (mode === "import") {
  const opts = { blank: [] }
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (!a.startsWith("--")) opts.file = a
    else if (a === "--blank") opts.blank.push(args[++i])
    else if (["--lab", "--force"].includes(a)) opts[a.slice(2)] = true
    else opts[a.slice(2)] = args[++i]
  }
  if (!opts.file || !opts.name || !["dev", "holdout"].includes(opts.split) || !opts.condition) {
    console.error("Need <file> --name <n> --split dev|holdout --condition speakers|headphones|say|lab")
    process.exit(2)
  }
  env.VOICE_IMPORT = JSON.stringify(opts)
  file = "src/__tests__/voice/eval/import.test.ts"
} else {
  env.VOICE_EVAL_REPORT = "1"
  env.VOICE_EVAL_HOLDOUT = "1"
  if (args.includes("--update-baseline")) env.VOICE_EVAL_UPDATE = "1"
}

const r = spawnSync("npx", ["vitest", "run", file, "--reporter=dot", "--silent=false"], { stdio: "inherit", env })
process.exit(r.status ?? 1)
