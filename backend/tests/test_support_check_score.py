"""
The saved evidence map score matches the code and passes. No network needed:

    python tests/test_support_check_score.py
"""
import os
import sys

os.environ.setdefault("OPENAI_API_KEY", "test")
os.environ.setdefault("TAVILY_API_KEY", "test")

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "benchmarks"))

import asyncio  # noqa: E402
import contextlib  # noqa: E402
import io  # noqa: E402
import json  # noqa: E402
import tempfile  # noqa: E402
from pathlib import Path  # noqa: E402

import support_check_eval as ev  # noqa: E402

failures = []


def check(label, cond, detail=""):
    print(f"  {'PASS' if cond else 'FAIL'}  {label}{'  ' + detail if detail and not cond else ''}")
    if not cond:
        failures.append(label)


def row(category, *statuses, claim="c"):
    return {"category": category, "sentence": "s", "claim": claim, "statuses": [{"status": s, "reason": ""} for s in statuses]}


print("\n[1] The saved score")

RERUN = "run `python benchmarks/support_check_eval.py` from backend/ and commit benchmarks/support_check_score.json"
saved = json.loads(ev.SCORE_FILE.read_text()) if ev.SCORE_FILE.exists() else None
check("a score is saved", bool(saved), RERUN)
if saved:
    check("it was measured on this evidence_map.py and this eval", saved["code_sha256"] == ev.code_hash(), RERUN)
    check("it passes the marks", ev.gate_failures(saved) == [], str(ev.gate_failures(saved)))
    check("it covers every claim",
          saved["true_claims"] + saved["false_claims"] == sum(len(c) for c in ev.SETS.values()), str(saved))
    # Floors: deleting a hard case would otherwise turn a failing score into a passing one.
    check("no claims were removed",
          saved["false_claims"] >= 101 and saved["true_claims"] >= 45 and len(ev.SETS["held_out"]) >= 10, str(saved))
    check("every claim ran three times", saved["repeats"] == 3, str(saved["repeats"]))
backend = Path(__file__).resolve().parent.parent
check("the hash covers evidence_map.py and the eval",
      set(ev.SCORED_FILES) == {backend / "agent" / "evidence_map.py", backend / "benchmarks" / "support_check_eval.py"})


print("\n[2] The marks")

GOOD_TRUE = [row("true", "supported", "supported", "supported")] * 8
GOOD_FALSE = [row("reversed", "contradicted", "partial", "insufficient")] * 5
MISSED_TRUE = row("true", "supported", "partial", "supported", claim="missed")

check("all right passes", ev.gate_failures(ev.score(GOOD_TRUE + GOOD_FALSE)) == [])
check("8 of 10 true claims passes", ev.gate_failures(ev.score(GOOD_TRUE + [MISSED_TRUE] * 2 + GOOD_FALSE)) == [])
check("7 of 10 true claims fails", len(ev.gate_failures(ev.score(GOOD_TRUE[:7] + [MISSED_TRUE] * 3 + GOOD_FALSE))) == 1)
MISSED_FALSE = row("overstated", "partial", "supported", "partial")
check("one missed false claim passes", ev.gate_failures(ev.score(GOOD_TRUE + GOOD_FALSE + [MISSED_FALSE])) == [])
check("two missed false claims fail",
      len(ev.gate_failures(ev.score(GOOD_TRUE + GOOD_FALSE + [MISSED_FALSE] * 2))) == 1)
REPEATED = row("dropped", "supported", "supported", "partial")
check("one false claim Supported twice fails", len(ev.gate_failures(ev.score(GOOD_TRUE + GOOD_FALSE + [REPEATED]))) == 1)
check("a check that never ran fails, even on a false claim",
      len(ev.gate_failures(ev.score(GOOD_TRUE + GOOD_FALSE + [row("reversed", "contradicted", "check_failed", "partial")]))) == 1)
check("missed claims are named with their sentence",
      ev.score(GOOD_TRUE + [MISSED_TRUE])["missed"] == [{"category": "true", "sentence": "s", "claim": "missed"}])


print("\n[3] Saving")

tmp = Path(tempfile.mkdtemp())
ev.OUT, ev.SCORE_FILE = tmp / "out", tmp / "score.json"


async def no_disputes(label):
    pass


def answers(false_status):
    async def run_once(cases, seed):
        return {n: {"status": "supported" if c[0] == "true" else false_status, "reason": ""} for n, c in enumerate(cases)}
    return run_once


def run(false_status, sets):
    ev.run_once = answers(false_status)
    with contextlib.redirect_stdout(io.StringIO()):
        return asyncio.run(ev.main("t", sets))


ev.evaluate_disputes = no_disputes
check("a failing run reports failure", run("supported", list(ev.SETS)) is False)
check("  ...and saves nothing", not ev.SCORE_FILE.exists())
check("a partial run saves nothing", run("contradicted", ["new"]) is True and not ev.SCORE_FILE.exists())
check("naming a set twice saves nothing",
      run("contradicted", ["original", *ev.SETS]) is True and not ev.SCORE_FILE.exists())
ev.SCORE_FILE.unlink(missing_ok=True)
check("a full passing run saves the score", run("contradicted", list(ev.SETS)) is True and ev.SCORE_FILE.exists())

code = tmp / "code.py"
code.write_text("a = 1\n")
ev.SCORED_FILES = (code,)
before = ev.code_hash()
code.write_text("a = 2\n")
check("changing the code changes its hash", ev.code_hash() != before)

print()
if failures:
    print(f"{len(failures)} FAILED")
    sys.exit(1)
print("All support check score tests passed.")
