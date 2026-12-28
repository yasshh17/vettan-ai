from __future__ import annotations

import argparse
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
RUNS = [("gpt-4.1-mini", 1), ("gpt-4.1-mini", 2), ("gpt-4.1-mini", 3)]
REVIEW_RUN = ("gpt-4.1-mini", 1)
RESULTS = HERE / "results" / "evidence_map"


def slug(text):
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:48]


async def load_answer(question, reuse, out):
    name = slug(question)
    if reuse:
        return json.loads((RESULTS / reuse / f"{name}.answer.json").read_text())
    answer = await rp.research_complete(question)
    saved = {"question": question, "output": answer["output"], "sources": answer.get("sources") or [],
             "answer_cost_usd": answer["analytics"].get("estimated_cost_usd")}
    (out / f"{name}.answer.json").write_text(json.dumps(saved, indent=2))
    return saved


async def load_pages(answer, out):
    path = out / f"{slug(answer['question'])}.pages.json"
    if path.exists():
        return json.loads(path.read_text()), 0.0
    pages = await em.read_pages(answer["sources"])
    path.write_text(json.dumps(pages, indent=2, ensure_ascii=False))
    return pages, em.pages_cost(pages)


def things_report(draft, results, kept):
    labels = {t["label"] for t in kept}
    rows = []
    for n, t in enumerate(draft["things_to_know"]):
        checks = {k: v for k, v in (results or {}).items() if k == f"thing:{n}" or k.startswith(f"thing:{n}:")
                  or k == f"gap:{n}"}
        rows.append({"label": t["label"], "kind": t["kind"], "kept": t["label"] in labels,
                     "checks": {k: f"{v.get('status')}: {v.get('reason')}" for k, v in checks.items()}})
    return rows


async def run(reuse, out):
    rows = []
    real_apply = em.apply_support
    seen = {}

    def spy(draft, results):
        built = real_apply(draft, results)
        seen["things"] = things_report(draft, results, built["things_to_know"])
        return built

    em.apply_support = spy
    for question in QUESTIONS:
        answer = await load_answer(question, reuse, out)
        pages, read_cost = await load_pages(answer, out)
        rows.append({"question": question, "pages": pages, "pages_cost": read_cost})
        for model, n in RUNS:
            seen.clear()
            try:
                built, error = await em.build_with_timeout(question, answer["output"], answer["sources"],
                                                           model, pages=pages), None
            except em.MapBuildError as e:
                built, error = e.partial, e.code
            (out / f"{slug(question)}.{model}.run{n}.json").write_text(
                json.dumps({"error": error, "map": built, "things": seen.get("things")}, indent=2, ensure_ascii=False))
            rows.append({"question": question, "model": model, "run": n, "built": built, "error": error,
                         "things": seen.get("things") or []})
    return rows


def report(rows, out):
    header = (f"{'question':<30} {'model':<13} {'run':>3} {'groups':<10} {'proposed':>8} "
              f"{'removed nc/ck/fl':>16} {'kept':>4} {'sup':>3} {'par':>3} {'con':>3} {'cnf':>3} "
              f"{'secs':>5} {'cost':>7}  result")
    print(header)
    print("-" * len(header))
    totals = {}
    for row in rows:
        q = row["question"][:30]
        if "pages" in row:
            reads = [p["read_as"] for p in row["pages"]]
            print(f"{q:<30} pages read once: full {reads.count('full_text')}, abstract {reads.count('abstract')}, "
                  f"excerpt {reads.count('excerpt')}, cost {row['pages_cost']:.4f}")
            continue
        b = row["built"]
        if b is None:
            print(f"{q:<30} {row['model']:<13} {row['run']:>3} FAILED before a map: {row['error']}")
            totals.setdefault(row["model"], []).append((None, None, row["error"]))
            continue
        c = b["counts"]
        s = c["steps_by_status"]
        r = c["removed_by"]
        secs = b["timing_ms"]["total"] / 1000
        print(f"{q:<30} {row['model']:<13} {row['run']:>3} {b['group_order']:<10} {c['steps_proposed']:>8} "
              f"{r['no_citation']:>8}/{r['check_insufficient']}/{r['check_failed']:<5} {c['steps']:>4} "
              f"{s['supported']:>3} {s['partial']:>3} {s['contradicted']:>3} {s['conflicting']:>3} "
              f"{secs:>5.1f} {b['cost_usd'] or 0:>7.4f}  "
              f"{'NO MAP: ' + row['error'] if row['error'] else 'map'}  narrowed {c.get('citations_narrowed', 0)}")
        for t in row["things"]:
            print(f"    {'KEPT   ' if t['kept'] else 'DROPPED'} {t['kind']:<7} {t['label'][:70]}")
            for key, verdict in t["checks"].items():
                print(f"        {key}: {verdict[:110]}")
        totals.setdefault(row["model"], []).append((secs, b["cost_usd"] or 0, row["error"]))
    print()
    for model, runs in totals.items():
        done = [r for r in runs if r[0] is not None]
        print(f"{model}: {len(runs)} runs, {sum(1 for r in runs if r[2])} with no map, "
              f"average {sum(r[0] for r in done) / len(done):.1f}s and ${sum(r[1] for r in done) / len(done):.4f} per run")
    print(f"Page reading: ${sum(r['pages_cost'] for r in rows if 'pages' in r):.4f} in total")
    print(f"\nSaved to {out}")


def cell(text):
    return str(text or "").replace("|", "\\|").replace("\n", " ")


def cited(quotes, sources):
    texts, links = [], []
    for q in quotes:
        first, last = q["sentences"]
        where = " > ".join(cell(x) for x in (q.get("heading"), q.get("columns")) if x)
        number = f"{q['source_id']} \u27e6{first}\u27e7" if first == last else f"{q['source_id']} \u27e6{first}\u2013{last}\u27e7"
        texts.append(f"{number} {('(' + where + ') ') if where else ''}\"{cell(q['text'])}\"")
        links.append(f"[{q['source_id']}]({sources[q['source_id']]['url']})")
    return "<br><br>".join(texts) or "none", "<br>".join(dict.fromkeys(links)) or "none"


def review(rows, out):
    lines = [
        "# Evidence map review",
        "",
        f"One run per question, chosen before the trial ran: {REVIEW_RUN[0]}, run {REVIEW_RUN[1]}. "
        f"Statuses and reasons come from the support check ({em.SUPPORT_MODEL}). Fill in My verdict.",
        "",
    ]
    for row in rows:
        if "pages" in row or (row.get("model"), row.get("run")) != REVIEW_RUN:
            continue
        b = row["built"]
        lines += [f"## {row['question']}", ""]
        if b is None:
            lines += [f"No map: the build failed ({row['error']}).", ""]
            continue
        sources = {s["id"]: s for s in b["sources"]}
        result = f"no map returned ({row['error']}); the steps that survived are below" if row["error"] else "map returned"
        lines += [f"Groups: {b['group_order']}. Result: {result}.", ""]
        lines += [f"- {s['id']}: [{cell(s['title']) or s['url']}]({s['url']}) ({s['read_as']})" for s in b["sources"]]
        lines += ["", "| # | Item | Status | Reason | Cited text | Source | My verdict |",
                  "|---|---|---|---|---|---|---|"]
        groups = {g["id"]: g["title"] for g in b["groups"]}
        for n, s in enumerate(b["steps"], 1):
            text, links = cited(s["quotes"], sources)
            lines.append(f"| {n} | Step: {cell(s['label'])} ({cell(groups.get(s['group_id']))}) | {s['status']} "
                         f"| {cell(s.get('reason'))} | {text} | {links} | |")
        if b["removed_steps"]:
            lines += ["", "Removed steps (not in the map):", "", "| Step | Why | Check's reason |", "|---|---|---|"]
            lines += [f"| {cell(r['label'])} | {r['reason']} | {cell(r.get('check_reason'))} |" for r in b["removed_steps"]]
        lines.append("")
    (out / "review.md").write_text("\n".join(lines))
    print(f"Review: {out / 'review.md'}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--reuse", help="date folder of saved answers to map again, e.g. 2026-12-25")
    parser.add_argument("--out", help="results folder name; saved page text in it is reused")
    args = parser.parse_args()
    out = RESULTS / (args.out or f"{datetime.now(timezone.utc):%Y-%m-%d}-citations")
    out.mkdir(parents=True, exist_ok=True)
    rows = asyncio.run(run(args.reuse, out))
    report(rows, out)
    review(rows, out)
