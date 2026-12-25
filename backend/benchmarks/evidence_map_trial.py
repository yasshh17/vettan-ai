from __future__ import annotations

import asyncio
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from dotenv import load_dotenv

load_dotenv(HERE.parent / ".env")

from agent import evidence_map as em
from agent import research_pipeline as rp

QUESTIONS = [
    "How do RAG systems work?",
    "Best AI browsers right now",
    "AI investment trends to watch",
    "Cancer vaccine developments",
    "Can you find a case where a cat needed surgery for an intestinal blockage?",
]
MODELS = ["gpt-4o-mini", "gpt-4.1-mini"]
OUT = HERE / "results" / "evidence_map" / datetime.now(timezone.utc).strftime("%Y-%m-%d")


def slug(text):
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:48]


def poor_reasons(built):
    c = built["counts"]
    reasons = []
    if c["quotes_proposed"] and c["quotes_matched"] / c["quotes_proposed"] < 0.5:
        reasons.append(f"only {c['quotes_matched']}/{c['quotes_proposed']} quotes matched")
    backed = c["steps_by_status"]["supported"] + c["steps_by_status"]["partial"]
    if c["steps"] and backed / c["steps"] < 0.5:
        reasons.append(f"only {backed}/{c['steps']} steps Supported or Partial")
    if c["steps"] < 3:
        reasons.append(f"{c['steps']} steps")
    return reasons


async def run():
    OUT.mkdir(parents=True, exist_ok=True)
    rows = []
    for question in QUESTIONS:
        answer = await rp.research_complete(question)
        sources = answer.get("sources") or []
        name = slug(question)
        (OUT / f"{name}.answer.json").write_text(json.dumps(
            {"question": question, "output": answer["output"], "sources": sources,
             "answer_cost_usd": answer["analytics"].get("estimated_cost_usd")}, indent=2))
        for model in MODELS:
            try:
                built = await em.build_with_timeout(question, answer["output"], sources, model)
            except em.MapBuildError as e:
                rows.append({"question": question, "model": model, "error": e.code})
                continue
            (OUT / f"{name}.{model}.json").write_text(json.dumps(built, indent=2, ensure_ascii=False))
            rows.append({"question": question, "model": model, "built": built})
    return rows


def report(rows):
    header = (f"{'question':<40} {'model':<13} {'quotes':>9} {'steps':>5} "
              f"{'sup/par/con/cnf/ins':>19} {'full/abs/exc':>12} {'secs':>5} {'cost':>8}")
    print(header)
    print("-" * len(header))
    poor = []
    for row in rows:
        q = row["question"][:40]
        if "error" in row:
            print(f"{q:<40} {row['model']:<13} FAILED: {row['error']}")
            poor.append((row["question"], row["model"], [f"build failed ({row['error']})"]))
            continue
        b = row["built"]
        c = b["counts"]
        s = c["steps_by_status"]
        reads = [src["read_as"] for src in b["sources"]]
        print(f"{q:<40} {row['model']:<13} {c['quotes_matched']:>4}/{c['quotes_proposed']:<4} {c['steps']:>5} "
              f"{s['supported']:>3}/{s['partial']}/{s['contradicted']}/{s['conflicting']}/{s['insufficient']:<7} "
              f"{reads.count('full_text'):>4}/{reads.count('abstract')}/{reads.count('excerpt'):<5} "
              f"{b['timing_ms']['total'] / 1000:>5.1f} {b['cost_usd'] or 0:>8.4f}")
        reasons = poor_reasons(b)
        if reasons:
            poor.append((row["question"], row["model"], reasons))
    print()
    if not poor:
        print("No poor maps.")
    for question, model, reasons in poor:
        print(f"POOR  {question} [{model}]: {'; '.join(reasons)}")
    print(f"\nSaved to {OUT}")


if __name__ == "__main__":
    report(asyncio.run(run()))
