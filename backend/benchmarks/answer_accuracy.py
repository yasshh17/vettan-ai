from __future__ import annotations

import argparse
import asyncio
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

parser = argparse.ArgumentParser()
parser.add_argument("--saved", help="folder with <slug>.answer.json files to audit as well")
parser.add_argument("--out", required=True)
parser.add_argument("--env-file", default=str(HERE.parent / ".env"))
parser.add_argument("--runs", type=int, default=3)
args = parser.parse_args()

from dotenv import load_dotenv

load_dotenv(args.env_file)

from agent import research_pipeline as rp

QUESTIONS = [
    "How do RAG systems work?",
    "Best AI browsers right now",
    "AI investment trends to watch",
    "Cancer vaccine developments",
    "Can you find a case where a cat needed surgery for an intestinal blockage?",
]
EXTRACT_MODEL = "gpt-4.1-mini"
EXTRACT_PROMPT = """List every specific detail in the text below:
- name: a person, organisation, company, product, study, trial, drug, place or named event
- number: any figure with its unit or symbol (percent, money, counts, multiples, ranges)
- date: a year, month, day or named period
- quote: words the text puts in quotation marks

Copy each detail exactly as it is written in the text, as short as it can be while still meaning the same thing. Skip generic words, headings and the link text "Source". List each distinct detail once."""
EXTRACT_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["details"],
    "properties": {"details": {"type": "array", "items": {
        "type": "object",
        "additionalProperties": False,
        "required": ["text", "kind"],
        "properties": {"text": {"type": "string"},
                       "kind": {"type": "string", "enum": ["name", "number", "date", "quote"]}},
    }}},
}

_LINK = re.compile(r"\[([^\]]*)\]\((https?://[^)\s]+)\)")
_NUMBER = re.compile(r"\d[\d,]*(?:\.\d+)?")
_MARKS = str.maketrans({"\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"', "\u2013": "-", "\u2014": "-"})


def slug(text):
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:48]


def norm(text):
    text = re.sub(r"[*`#]", "", (text or "").translate(_MARKS).lower())
    return re.sub(r"\s+", " ", text).strip()


def numbers(text):
    return {n.replace(",", "") for n in _NUMBER.findall(text or "")}


def plain(answer):
    return _LINK.sub(lambda m: m.group(1), answer)


def supported(detail, seen, seen_numbers):
    text = norm(detail["text"])
    if text and text in seen:
        return True
    if detail["kind"] in ("number", "date"):
        found = numbers(detail["text"])
        return bool(found) and found <= seen_numbers
    if text.endswith("'s") and text[:-2] in seen:
        return True
    return False


async def extract(answer):
    response = await rp.openai_client.chat.completions.create(
        model=EXTRACT_MODEL,
        messages=[{"role": "system", "content": EXTRACT_PROMPT}, {"role": "user", "content": plain(answer)}],
        response_format={"type": "json_schema",
                         "json_schema": {"name": "details", "strict": True, "schema": EXTRACT_SCHEMA}},
        temperature=0,
        max_tokens=4000,
    )
    body = norm(plain(answer))
    details, keys = [], set()
    for d in json.loads(response.choices[0].message.content)["details"]:
        key = norm(d["text"])
        if key and key in body and key not in keys:
            keys.add(key)
            details.append(d)
    covered = set().union(*(numbers(d["text"]) for d in details)) if details else set()
    for n in sorted(numbers(plain(answer)) - covered):
        details.append({"text": n, "kind": "number"})
    return details


async def audit(question, answer, seen_text):
    seen = norm(seen_text + " " + question)
    seen_numbers = numbers(seen_text + " " + question)
    details = await extract(answer)
    missing = [d for d in details if not supported(d, seen, seen_numbers)]
    urls = [m.group(2) for m in _LINK.finditer(answer)]
    return {
        "words": len(plain(answer).split()),
        "citations": len(urls),
        "sources_cited": len(set(urls)),
        "citations_off_list": sum(1 for u in urls if u not in seen_text),
        "details": len(details),
        "unsupported": missing,
    }


def context_text(sources):
    return rp._format_search_context(sources)


async def part_one(out):
    report = []
    for question in QUESTIONS:
        saved = json.loads((Path(args.saved) / f"{slug(question)}.answer.json").read_text())
        sources = [{"title": s["title"], "url": s["url"], "content": s["excerpt"]} for s in saved["sources"]]
        result = await audit(question, saved["output"], context_text(sources))
        report.append({"question": question, **result})
    return report


async def search_once(question, out):
    path = out / f"search.{slug(question)}.json"
    if path.exists():
        return json.loads(path.read_text())
    sub_queries = await rp.decompose_query(question)
    results = await rp.parallel_search(sub_queries, max_results_per_query=5)
    saved = {"question": question, "sub_queries": sub_queries, "sources": results["sources"]}
    path.write_text(json.dumps(saved, indent=2, ensure_ascii=False))
    return saved


async def part_two(out):
    report = []
    for question in QUESTIONS:
        search = await search_once(question, out)
        seen_text = context_text(search["sources"])
        answers = []
        for run in range(1, args.runs + 1):
            stats = rp._RunStats()
            answer = await rp.synthesize(question, search["sources"], stats=stats)
            if stats.synthesis_error:
                print(f"skipped a failed answer for {question!r}: {answer[:120]}")
                continue
            result = await audit(question, answer, seen_text)
            opening = next((p for p in answer.strip().split("\n\n") if not p.startswith("#")), "")
            answers.append({"run": run, "answer": answer, "opening": opening, **result})
        (out / f"answers.{slug(question)}.json").write_text(json.dumps(answers, indent=2, ensure_ascii=False))
        report.append({"question": question, "answers": answers})
    return report


def show(one, two):
    if one:
        print("PART 1: saved answers, details not in the source text the model saw\n")
    for row in one:
        print(f"{row['question']}  ({row['details']} details, {len(row['unsupported'])} not in sources, "
              f"{row['citations_off_list']} citations to URLs not in the sources)")
        for d in row["unsupported"]:
            print(f"   - [{d['kind']}] {d['text']}")
        print()
    print(f"PART 2: {args.runs} answers per question from one saved search\n")
    print(f"{'question':<30} {'run':>3} {'words':>5} {'cites':>5} {'srcs':>4} {'off':>3} {'details':>7} {'unsupp':>6}")
    t = {"answers": 0, "words": 0, "citations": 0, "details": 0, "unsupported": 0, "off": 0}
    for q in two:
        for a in q["answers"]:
            print(f"{q['question'][:30]:<30} {a['run']:>3} {a['words']:>5} {a['citations']:>5} "
                  f"{a['sources_cited']:>4} {a['citations_off_list']:>3} {a['details']:>7} {len(a['unsupported']):>6}")
            t["answers"] += 1
            t["words"] += a["words"]
            t["citations"] += a["citations"]
            t["details"] += a["details"]
            t["unsupported"] += len(a["unsupported"])
            t["off"] += a["citations_off_list"]
    n = t["answers"] or 1
    print(f"\nper answer: {t['unsupported'] / n:.1f} unsupported details, {t['details'] / n:.1f} details, "
          f"{t['words'] / n:.0f} words, {t['citations'] / n:.1f} citations, {t['off']} citations off the list")
    print("\nUnsupported details by answer:")
    for q in two:
        print(f"\n{q['question']}")
        for a in q["answers"]:
            items = "; ".join(d["text"] for d in a["unsupported"])
            print(f"   run {a['run']}: {items or 'none'}")
    print("\nHow each answer opens:")
    for q in two:
        for a in q["answers"]:
            print(f"   {q['question'][:40]:<40} run {a['run']}: {a['opening'][:110]}")


async def main():
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    one = await part_one(out) if args.saved else []
    two = await part_two(out)
    (out / "report.json").write_text(json.dumps({"part_one": one, "part_two": two}, indent=2, ensure_ascii=False))
    show(one, two)


if __name__ == "__main__":
    asyncio.run(main())
