# Voice eval

Recorded voice-mode sessions, replayed through the real `VoiceSession` and scored against when the
tester actually spoke. `npm run eval:voice` prints the table; `npm test` runs the same gates in CI
on dev only. The holdout is scored only by `npm run eval:voice`, so run it yourself before a release.
Dev also includes a built-in scripted session (`src/__tests__/voice/eval/scripted.ts`) with an
interruption in it, so dev can fail on a missed one.

| Folder | What's in it | Who reads it |
|---|---|---|
| `dev/` | Recordings anyone may open and tune against | Anyone |
| `~/vettan-voice-holdout/` | Recordings used only for scoring; reports show totals, never transcripts. Outside the repo, so agents working in it never come across them and they're never published. `VOICE_HOLDOUT_DIR` points elsewhere | Only the tester who made them |
| `superseded/` | Recordings whose taps only made sense under older behaviour; kept, not scored | Anyone |
| `scripts/` | The phrases read during a recording, in order | Anyone |
| `baseline.json` | The scores a change must not get worse than | Changed only by `--update-baseline`, which writes nothing if a gate fails |

## Record a session

1. On localhost, open DevTools → Console, set the level to show **Verbose** messages and filter on `[voice]`.
2. Run `localStorage.voiceDebug = "1"` in the console, then reload.
3. Open voice mode and follow a script from `scripts/`. **Press M just as you start each phrase**;
   mark *n* is matched to line *n*. Press nothing else between phrases (a stray M shifts every label).
4. Before closing voice mode, right-click the console → **Save as…**. The log is deleted when voice
   mode closes and it's never sent anywhere.
5. Run `localStorage.removeItem("voiceDebug")` when you're done.

## Import it

```bash
cd frontend
npm run eval:voice:import -- ~/Downloads/localhost-123.log --name speakers-2026-12-23 \
  --split holdout --condition speakers --script evals/voice/scripts/real-voice-v1.txt
```

- It lists every word heard that isn't in the answer or the script. Re-run with
  `--blank "<word or phrase>"` (repeatable) to replace anything private with `xxx`, keeping word counts.
- It replays the recording and rejects it unless every decision (pauses, stops, sends, holds) comes
  out the same. A recording made before a code change can't pass this; record again.
- `--split holdout` files it under `~/vettan-voice-holdout/`. Run that import yourself, so the
  transcripts reach only your terminal.
- Nothing under `evals/` is committed without the tester's OK.

## What's scored

| Metric | Definition | Gate |
|---|---|---|
| Unintended sends | A request with no mark in the 15 s before it, or one with more than half its words in three-word runs copied from the answer: echo or noise sent as a question | 0, always |
| False pauses | A pause with no mark in the 10 s before it, per 10 min of playback | 0 on dev; holdout no worse than baseline |
| Recall | Marks while the answer is playing, followed by a pause within 10 s. A mark while it's already paused counts as a question | No worse than baseline |
| Latency p50/p95 | Mark to pause | p95 no worse than baseline + 300 ms |
| Chrome misses | Uncaught marks where Chrome returned no word outside the answer | Reported only |
| WER | Word error rate of each sent question against its script line | Reported only |
| Held / clipped per question | Questions held for a tap, or asked to repeat | No worse than baseline |
| Held per interruption | Interruptions that ended in a held question ("Heard: …") instead of a plain pause | No worse than baseline |
| Send delay p50 | End of speech to send | No worse than baseline + 200 ms |

A gated metric the baseline has can't go missing, and fewer recordings, interruption marks or
questions than the baseline fails, so no gate passes by measuring less.

The 10 s window comes from the longest recognizer lag measured (9 s) and isn't tuned per change.
The eval also runs four deliberately broken versions, including one that never pauses, and each
must fail a gate.

## Limits

- **Open loop.** A recording can't say what Chrome would have heard after a different decision.
  Counts after the replay first leaves the recording's path still gate, and are also shown apart.
- **Approximate levels.** Mic levels are rebuilt from the logged sound edges and peaks.
- **No recognizer test.** It can't measure Chrome's recognizer beyond the WER of what it returned.
- **The holdout is kept apart, not locked.** Anything that can read your home folder can read it;
  keeping it outside the repo only stops agents and searches in the repo from coming across it.
- **Lab recordings** (`lab-*`) came from the voice lab page, not the app: no decisions to check, and
  questions were scripted in. The timing run's WER also counts its corrections and phrases read
  back to back, which merge into one question.
