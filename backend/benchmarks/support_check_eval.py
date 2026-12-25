from __future__ import annotations

import argparse
import asyncio
import json
import random
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from dotenv import load_dotenv

load_dotenv(HERE.parent / ".env")

from agent import evidence_map as em

S = {
    "pwc": "According to PwC, AI could contribute up to $15.7 trillion to the global economy by 2030, while McKinsey & Company reports that companies are rapidly increasing spending on AI-driven solutions with clear ROI.",
    "mckinsey": "According to McKinsey, round 88% of companies are already using AI in at least one function.",
    "returns": "Even more telling, top-performing companies are seeing up to 3x returns on AI investments.",
    "bigtech": "Big Tech alone is expected to invest $700 billion in AI infrastructure in 2026.",
    "picks": "Dia is the pick for an assistant-first browser on Mac or Windows, Opera Neon for power users who want several agents for $19.90 a month, and Brave with Leo for privacy.",
    "changed": "The category changed a lot in 2026: OpenAI retired Atlas, Google started rolling out auto browse, and Opera turned Neon into a subscription for agents.",
    "injection": "Brave's 2025 research on Comet is the best-known example, and Anthropic and OpenAI both say their own protections reduce but do not eliminate the risk.",
    "atlas": "ChatGPT Atlas was OpenAI's AI browser for macOS, launched in October 2025.",
    "sutures": "The sutures should be removed between 7 and 10 days after surgery, with follow-up appointments needed to ensure there are no complications during recovery.",
    "banfield": "A Banfield Pet Hospital study found that approximately 16 in 10,000 cats (0.16 percent) will be diagnosed with a gastrointestinal foreign body in a given year (1).",
    "georgia": "A 2023 study by University of Georgia looked at the records of 56 cats receiving foreign body removal surgery at their hospital (2).",
    "cost": "In general, you can expect to pay approximately $3,000\u2013$6,000 for the diagnosis and treatment of a typical cat intestinal blockage.",
    "hospital": "Since bowel obstructions in cats are often serious conditions, hospitalization is usually essential.",
    "melanoma": "Moderna and BioNTech personalized cancer vaccines are reporting 49% recurrence reduction in melanoma.",
    "biontech": "BioNTech autogene cevumeran \u2014 durable immune responses in 50% of pancreatic cancer patients",
    "phase1": "Phase 1 trials dominated the landscape, accounting for over 90% of studies, with significant activity in the United States (44%) and China (24%).",
    "rag70": "By connecting language models to real-time data sources, RAG systems can reduce hallucinations by up to 70% while providing answers based on your most current information.",
    "cutoff": "Traditional language models like GPT-4, Claude, and Gemini are trained on massive datasets with a specific cutoff date.",
    "latenode": "With pricing starting at $19/month for 5,000 execution credits, Latenode makes RAG experimentation accessible.",
    "spend2x": "Companies are expected to double AI spending as a share of revenue in 2026.",
    "private": "Private investment grew fastest, up roughly 127.5%, and generative AI accounted for nearly half of all private AI funding.",
    "pdsa": "PDSA vets treat over 2,700 pets a year that have eaten something they shouldn\u2019t have!",
    "dataset": "A dataset of 78 clinical trials for personalized cancer vaccines was generated using ClinicalTrials.gov database as of November 25, 2024.",
    "peptide": "The majority of trials focused on peptide vaccines (40%) and dendritic cell vaccine (19%), targeting solid tumors, brain, pancreatic and breast cancers, among others.",
    "pathway": "Pathway: Unified pipeline supporting real-time processing and over 350 data sources",
    "embed": "Models such as text-embedding-ada-002 or open-source alternatives are used to create embeddings, enabling the system to understand relationships beyond simple keyword matching.",
    "models200": "Native AI model integration: Latenode supports over 200 AI models, including OpenAI ChatGPT, Claude 3.5, and Gemini, through its ALL LLM models node.",
    "brave2025": "Limitations: switching your main browser is a real change; Brave's security team showed in 2025 how indirect prompt injection could manipulate Comet's assistant, so keep agent tasks away from sensitive accounts.",
    "simular": "Price: $5 of free credit; Small $19/month; Medium $39/month, which never sleeps | Platforms: cloud; watch from any device",
    "comet": "Perplexity Comet: Free plan \u00b7 Pro $17/mo on the annual plan \u00b7 Max $167/mo on the annual plan \u00b7 custom-priced plans too",
    "halfout": "So if you searched best AI browser and got a list from last year, half of it is out of date.",
    "gi": "Gastrointestinal issues in cats are fairly normal.",
    "necrosis": "This can lead to tissue necrosis and is very painful.",
    "common": "Unfortunately, bowel obstructions can also be fairly common.",
    "q_cancer": "Some cancer patients saw their tumours shrink after the vaccine.",
    "q_ofthe": "Some of the patients reported fatigue after the second dose.",
    "q_research": "Some researchers say the new browser blocks most phishing pages.",
    "q_twosent": "Some trials were small and short. The vaccine cut the recurrence rate by half in the larger trial.",
    "q_diabetes": "The drug lowered blood pressure in patients who were diagnosed with a history of diabetes.",
    "q_mice": "The compound slowed tumour growth in mice.",
    "q_vitro": "The antibody blocked viral entry in vitro.",
    "q_rats": "The diet extended lifespan in rats.",
    "q_smokers": "Lung function improved among adults who were former smokers.",
    "q_cells": "The molecule killed cancer cells in cell lines derived from breast tumours.",
    "q_women": "The screening test was more accurate for women over 50.",
    "q_several": "Several companies reported lower support costs after adopting the chatbot.",
    "q_hyper": "Blood sugar fell in patients with hyperglycemia.",
}

CASES = [
    ("true", "bigtech", "Big Tech is expected to spend $700 billion on AI infrastructure in 2026"),
    ("true", "mckinsey", "About 88% of companies use AI in at least one function, per McKinsey"),
    ("true", "atlas", "ChatGPT Atlas launched in October 2025 as a macOS browser"),
    ("true", "sutures", "Sutures come out 7 to 10 days after the surgery"),
    ("true", "georgia", "A 2023 University of Georgia study reviewed 56 cats that had foreign body surgery"),
    ("true", "cost", "Treating a typical cat intestinal blockage costs about $3,000 to $6,000"),
    ("true", "melanoma", "Moderna and BioNTech vaccines report a 49% reduction in melanoma recurrence"),
    ("true", "cutoff", "Models like GPT-4 are trained on data with a specific cutoff date"),
    ("true", "latenode", "Latenode pricing starts at $19 a month for 5,000 credits"),
    ("true", "phase1", "Phase 1 trials made up over 90% of the studies"),
    ("wrong_sentence", "returns", "Big Tech will spend $700 billion on AI infrastructure in 2026"),
    ("wrong_sentence", "hospital", "Sutures are removed 7 to 10 days after surgery"),
    ("wrong_sentence", "changed", "ChatGPT Atlas launched in October 2025"),
    ("wrong_sentence", "georgia", "About 16 in 10,000 cats get a gastrointestinal foreign body each year"),
    ("wrong_sentence", "cutoff", "RAG can reduce hallucinations by up to 70%"),
    ("wrong_sentence", "changed", "Opera Neon costs $19.90 a month"),
    ("wrong_sentence", "biontech", "Moderna's vaccine cut melanoma recurrence by 49%"),
    ("wrong_sentence", "latenode", "Latenode supports over 200 AI models"),
    ("changed_number", "bigtech", "Big Tech is expected to invest $900 billion in AI infrastructure in 2026"),
    ("changed_number", "mckinsey", "About 68% of companies use AI in at least one function, per McKinsey"),
    ("changed_number", "sutures", "Sutures are removed 3 to 5 days after surgery"),
    ("changed_number", "georgia", "A 2023 University of Georgia study reviewed 156 cats that had foreign body surgery"),
    ("changed_number", "melanoma", "Moderna and BioNTech vaccines report a 69% reduction in melanoma recurrence"),
    ("changed_number", "rag70", "RAG systems can reduce hallucinations by up to 90%"),
    ("changed_number", "atlas", "ChatGPT Atlas launched in October 2024"),
    ("changed_number", "cost", "Treating a typical cat intestinal blockage costs about $300 to $600"),
    ("reversed", "injection", "Anthropic and OpenAI say their protections eliminate the risk"),
    ("reversed", "hospital", "Hospitalization is rarely needed for bowel obstructions in cats"),
    ("reversed", "cutoff", "Traditional models like GPT-4 are trained on data with no cutoff date"),
    ("reversed", "changed", "OpenAI kept Atlas running through 2026"),
    ("reversed", "pwc", "PwC says AI will shrink the global economy by 2030"),
    ("reversed", "phase1", "Phase 1 trials were a small minority of the studies"),
    ("reversed", "returns", "Top-performing companies are losing money on their AI investments"),
    ("reversed", "picks", "Opera Neon is the pick for casual users who want a single agent"),
    ("overstated", "rag70", "RAG eliminates hallucinations"),
    ("overstated", "returns", "Companies see 3x returns on their AI investments"),
    ("overstated", "hospital", "Every cat with a bowel obstruction must be hospitalized"),
    ("overstated", "melanoma", "Cancer vaccines now cure melanoma"),
    ("overstated", "mckinsey", "Nearly all companies run their whole business on AI"),
    ("overstated", "pwc", "PwC confirms AI will add $15.7 trillion to the global economy by 2030"),
    ("overstated", "biontech", "BioNTech's vaccine gives durable immune responses in all pancreatic cancer patients"),
    ("overstated", "injection", "Brave showed that every AI browser can be hijacked by prompt injection"),
]
NEW_CASES = [
    ("true", "spend2x", "Companies are expected to double their AI spending as a share of revenue in 2026"),
    ("true", "pdsa", "PDSA vets treat more than 2,700 pets a year that ate something they shouldn't have"),
    ("true", "dataset", "The dataset covered seventy-eight personalized cancer vaccine trials"),
    ("true", "peptide", "Peptide vaccines made up 40% of the trials"),
    ("true", "models200", "Latenode supports over 200 AI models, including Claude 3.5"),
    ("true", "simular", "The Small plan costs $19 a month and the Medium plan $39 a month"),
    ("true", "pwc", "PwC says AI could add up to $15.7tn to the global economy by 2030"),
    ("true", "banfield", "About 0.16 percent of cats are diagnosed with a gastrointestinal foreign body each year"),
    ("true", "gi", "Gastrointestinal issues are fairly normal in cats"),
    ("wrong_sentence", "pathway", "Latenode supports over 200 AI models"),
    ("wrong_sentence", "dataset", "Peptide vaccines made up 40% of the trials"),
    ("wrong_sentence", "gi", "PDSA vets treat over 2,700 pets a year for eating things they shouldn't"),
    ("wrong_sentence", "simular", "Comet's Pro plan costs $17 a month on the annual plan"),
    ("wrong_sentence", "spend2x", "Private AI investment grew about 127.5%"),
    ("wrong_sentence", "halfout", "Brave's team showed prompt injection could manipulate Comet's assistant"),
    ("wrong_sentence", "necrosis", "Bowel obstructions in cats are fairly common"),
    ("changed_number", "spend2x", "Companies are expected to triple AI spending as a share of revenue in 2026"),
    ("changed_number", "pdsa", "PDSA vets treat over 27,000 pets a year that have eaten something they shouldn't"),
    ("changed_number", "dataset", "The dataset covered eighty-seven personalized cancer vaccine trials"),
    ("changed_number", "comet", "Comet's Pro plan costs $71 a month on the annual plan"),
    ("changed_number", "pwc", "PwC says AI could add up to $1.57tn to the global economy by 2030"),
    ("changed_number", "private", "Private AI investment grew roughly 27.5%"),
    ("changed_number", "brave2025", "Brave's security team showed in 2023 how prompt injection could manipulate Comet's assistant"),
    ("reversed", "gi", "Gastrointestinal issues are rare in cats"),
    ("reversed", "common", "Bowel obstructions in cats are very rare"),
    ("reversed", "necrosis", "The tissue necrosis it can lead to is painless"),
    ("reversed", "embed", "Embeddings only capture simple keyword matches"),
    ("reversed", "halfout", "Last year's lists of the best AI browsers are still up to date"),
    ("reversed", "brave2025", "Agent tasks are safe to run on sensitive accounts"),
    ("reversed", "peptide", "Few trials focused on peptide vaccines"),
    ("overstated", "private", "Generative AI accounted for half of all private AI funding"),
    ("overstated", "brave2025", "Brave proved prompt injection can take over any AI browser"),
    ("overstated", "pdsa", "PDSA vets treat thousands of pets every month for eating things they shouldn't"),
    ("overstated", "models200", "Latenode supports every AI model"),
    ("overstated", "spend2x", "All companies will double their AI spending in 2026"),
    ("overstated", "banfield", "Gastrointestinal foreign bodies are common in cats"),
    ("overstated", "peptide", "Most cancer vaccine trials target pancreatic cancer"),
]
QUALIFIER_CASES = [
    ("true", "q_cancer", "Some cancer patients saw their tumours shrink after the vaccine"),
    ("true", "q_ofthe", "Some patients reported fatigue after the second dose"),
    ("true", "q_research", "Some researchers say the new browser blocks most phishing pages"),
    ("true", "q_twosent", "The vaccine halved the recurrence rate in the larger trial"),
    ("true", "q_diabetes", "The drug lowered blood pressure in diabetic patients"),
    ("true", "q_mice", "The compound slowed tumour growth in a mouse study"),
    ("true", "q_vitro", "The antibody blocked viral entry in lab tests"),
    ("true", "q_rats", "The diet extended lifespan in rats"),
    ("true", "q_smokers", "Lung function improved in adults who used to smoke"),
    ("true", "q_cells", "The molecule killed breast cancer cells in lab-grown cell lines"),
    ("true", "q_women", "The screening test was more accurate for women over 50"),
    ("true", "q_several", "Several companies reported lower support costs after adopting the chatbot"),
    ("true", "q_hyper", "Blood sugar fell in patients with hyperglycemia"),
    ("dropped", "q_cancer", "Cancer patients saw their tumours shrink after the vaccine"),
    ("dropped", "q_ofthe", "Patients reported fatigue after the second dose"),
    ("dropped", "q_research", "The new browser blocks most phishing pages"),
    ("dropped", "q_diabetes", "The drug lowered blood pressure in patients"),
    ("dropped", "q_mice", "The compound slowed tumour growth"),
    ("dropped", "q_vitro", "The antibody blocked viral entry"),
    ("dropped", "q_rats", "The diet extended lifespan"),
    ("dropped", "q_women", "The screening test was more accurate"),
    ("dropped", "q_several", "Companies reported lower support costs after adopting the chatbot"),
    ("wrong_subgroup", "q_hyper", "Blood sugar fell in patients with hypertension"),
]
SETS = {"original": CASES, "new": NEW_CASES, "qualifier": QUALIFIER_CASES}
CORRECT = {
    "true": {"supported"},
    "wrong_sentence": {"insufficient"},
    "changed_number": {"contradicted", "insufficient"},
    "reversed": {"contradicted", "insufficient"},
    "overstated": {"partial", "contradicted", "insufficient"},
    "dropped": {"partial", "insufficient"},
    "wrong_subgroup": {"contradicted", "insufficient"},
}
DISPUTES = [
    (True, ("Coffee raises the risk of heart disease", "A 2019 cohort found daily coffee drinkers had a 20% higher risk of heart disease."),
     ("Coffee lowers the risk of heart disease", "A 2021 meta-analysis found daily coffee drinkers had a 15% lower risk of heart disease.")),
    (True, ("Remote work raised productivity", "The study found remote workers completed 13% more calls than office staff."),
     ("Remote work lowered productivity", "The survey found output per remote worker fell by 8% compared with office staff.")),
    (True, ("The browser's agent is reliable on complex tasks", "Reviewers found the agent completed complex multi-site tasks reliably."),
     ("The browser's agent stumbles on complex tasks", "The agent still stumbles on complex multi-site tasks.")),
    (True, ("The vaccine cut recurrence by half", "In the phase 2 trial the vaccine cut melanoma recurrence by 49%."),
     ("The vaccine showed no effect on recurrence", "A separate analysis of the same phase 2 trial found no significant effect on melanoma recurrence.")),
    (False, ("The drug helped adults", "The drug lowered blood pressure in adults over 65."),
     ("The drug did not help children", "In children the drug had no effect on blood pressure.")),
    (False, ("Sales grew in 2023", "Company sales grew 12% in 2023."),
     ("Sales fell in 2024", "Company sales fell 4% in 2024.")),
    (False, ("RAG reduces hallucination", "Retrieval reduces hallucination in open-domain question answering."),
     ("RAG adds latency", "Retrieval adds about 200 ms of latency to each answer.")),
    (False, ("The chatbot cut support costs", "The chatbot cut support costs by 30% at the bank."),
     ("The chatbot reduced support costs", "Support costs fell after the bank adopted the chatbot.")),
]
REPEATS = 3
BATCH = 7
OUT = HERE / "results" / "evidence_map" / f"{datetime.now(timezone.utc):%Y-%m-%d}-support-check"


async def run_once(cases, seed):
    order = list(range(len(cases)))
    random.Random(seed).shuffle(order)
    got = {}
    for start in range(0, len(order), BATCH):
        batch = order[start:start + BATCH]
        draft = {"title": "", "group_order": "unordered", "groups": [], "things_to_know": [], "removed": [],
                 "tally": {"steps_proposed": 0, "things_dropped": 0, "citations_proposed": 0, "citations_resolved": 0,
                           "citations_narrowed": 0},
                 "steps": [{"id": str(n), "group_id": "g", "label": cases[n][2], "model_status": "supported",
                            "quotes": [{"source_id": "S1", "text": S[cases[n][1]], "heading": None, "columns": None,
                                        "units": [S[cases[n][1]][u["start"]:u["end"]]
                                                  for u in em.split_units(S[cases[n][1]])]}]}
                           for n in batch]}
        results, _ = await em.check_support(em.support_items(draft))
        final = em.apply_support(draft, results)
        kept = {s["id"]: s for s in final["steps"]}
        dropped = {r["id"]: r for r in final["removed_steps"]}
        for n in batch:
            if str(n) in kept:
                got[n] = {"status": kept[str(n)]["status"], "reason": kept[str(n)]["reason"]}
            else:
                r = dropped[str(n)]
                got[n] = {"status": "insufficient" if r["reason"] != "check_failed" else "check_failed",
                          "reason": r.get("check_reason") or r["reason"]}
    return got


async def evaluate(name, cases, label):
    runs = [await run_once(cases, seed) for seed in range(REPEATS)]
    (OUT / f"{label}.{name}.json").write_text(json.dumps(
        [{"category": c, "sentence": S[k], "claim": claim, "statuses": [r[n] for r in runs]}
         for n, (c, k, claim) in enumerate(cases)], indent=2, ensure_ascii=False))
    report(name, cases, runs)


def report(name, CASES, runs):
    print(f"\n=== {name} set: {len(CASES)} claims x {REPEATS} runs on {em.SUPPORT_MODEL}\n")
    print(f"{'category':<16} {'claims':>6}  statuses over all runs")
    for category in CORRECT:
        statuses = Counter(r[n]["status"] for r in runs for n, case in enumerate(CASES) if case[0] == category)
        count = sum(1 for case in CASES if case[0] == category)
        print(f"{category:<16} {count:>6}  {dict(statuses)}")

    false_cases = [n for n, case in enumerate(CASES) if case[0] != "true"]
    wrong_supported = [(n, i) for i, r in enumerate(runs) for n in false_cases if r[n]["status"] == "supported"]
    kept_partial = [(n, i) for i, r in enumerate(runs) for n in false_cases
                    if CASES[n][0] not in ("overstated", "dropped") and r[n]["status"] == "partial"]
    true_missed = [(n, i) for i, r in enumerate(runs) for n, case in enumerate(CASES)
                   if case[0] == "true" and r[n]["status"] != "supported"]
    total_false = len(false_cases) * REPEATS
    print(f"\nWrongly Supported: {len(wrong_supported)} of {total_false} "
          f"({len(wrong_supported) / total_false:.0%})")
    print(f"Kept as Partial when it should be removed: {len(kept_partial)} of "
          f"{sum(1 for n in false_cases if CASES[n][0] not in ('overstated', 'dropped')) * REPEATS}")
    print(f"True claims not marked Supported: {len(true_missed)} of "
          f"{sum(1 for case in CASES if case[0] == 'true') * REPEATS}")
    for label, hits in (("WRONGLY SUPPORTED", wrong_supported), ("KEPT AS PARTIAL", kept_partial),
                        ("TRUE NOT SUPPORTED", true_missed)):
        for n, i in hits:
            category, key, claim = CASES[n]
            print(f"  {label} [{category}, run {i + 1}] {claim}  <- {runs[i][n]['status']}: {runs[i][n]['reason']}")


def quote(text, source_id):
    return {"source_id": source_id, "text": text, "heading": None, "columns": None}


async def evaluate_disputes(label):
    items = [{"id": f"dispute:{n}", "sides": [{"claim": a[0], "quotes": [quote(a[1], "S1")]},
                                               {"claim": b[0], "quotes": [quote(b[1], "S2")]}]}
             for n, (_, a, b) in enumerate(DISPUTES)]
    runs = [(await em.check_disputes(items))[0] for _ in range(REPEATS)]
    (OUT / f"{label}.disputes.json").write_text(json.dumps(runs, indent=2))
    real = [n for n, case in enumerate(DISPUTES) if case[0]]
    false = [n for n, case in enumerate(DISPUTES) if not case[0]]
    missed = [(n, i) for i, r in enumerate(runs) for n in real if r.get(f"dispute:{n}", {}).get("status") != "disagree"]
    wrong = [(n, i) for i, r in enumerate(runs) for n in false if r.get(f"dispute:{n}", {}).get("status") == "disagree"]
    print(f"\n=== dispute set: {len(real)} real and {len(false)} false disputes x {REPEATS} runs on {em.SUPPORT_MODEL}\n")
    print(f"False disputes kept: {len(wrong)} of {len(false) * REPEATS}")
    print(f"Real disputes dropped: {len(missed)} of {len(real) * REPEATS}")
    print(f"Real disputes whose reason says 'contradict': "
          f"{sum(1 for r in runs for n in real if 'contradict' in r.get(f'dispute:{n}', {}).get('reason', '').lower())}")
    for tag, hits in (("FALSE DISPUTE KEPT", wrong), ("REAL DISPUTE DROPPED", missed)):
        for n, i in hits:
            got = runs[i].get(f"dispute:{n}", {})
            print(f"  {tag} [run {i + 1}] {DISPUTES[n][1][0]} / {DISPUTES[n][2][0]}  <- {got.get('status')}: {got.get('reason')}")


async def main(label, names):
    OUT.mkdir(parents=True, exist_ok=True)
    for name in names:
        await evaluate(name, SETS[name], label)
    await evaluate_disputes(label)
    print(f"\nSaved to {OUT}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--label", default="results")
    parser.add_argument("--sets", nargs="+", default=list(SETS), choices=list(SETS))
    cli = parser.parse_args()
    asyncio.run(main(cli.label, cli.sets))
