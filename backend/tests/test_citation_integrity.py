"""
A citation the model writes must be one it could copy from the prompt, and a statistic must
reach the model with the outcome its source measured. No network needed: the OpenAI client
and Tavily are faked and only the assembled prompt is checked.

    python tests/test_citation_integrity.py

Regression test for a production RSV answer that cited `domain.com` and narrowed a combined
outcome to one of its parts. Whether the model obeys the prompt can't be checked offline.
"""
import os
import sys

os.environ.setdefault("OPENAI_API_KEY", "test")
os.environ.setdefault("TAVILY_API_KEY", "test")

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import asyncio  # noqa: E402
import json  # noqa: E402
import re  # noqa: E402
from types import SimpleNamespace as NS  # noqa: E402

from agent import research_pipeline as rp  # noqa: E402

failures = []


def check(label, cond, detail=""):
    print(f"  {'PASS' if cond else 'FAIL'}  {label}{'  ' + detail if detail and not cond else ''}")
    if not cond:
        failures.append(label)


QUERY = "Do RSV vaccines prevent hospitalization in adults aged 75 and older, and how long does that protection last?"

# The combined endpoint is the detail the production answer dropped.
COMBINED = "95% effective against RSV-associated emergency department visits or hospitalization"

SOURCES = [
    {
        "title": "RSV Vaccine Effectiveness in Older Adults",
        "url": "https://www.cdc.gov/rsv/vaccines/older-adults.html",
        "content": f"Among adults aged 75 and older, a single dose was {COMBINED} during the first season.",
        "score": 0.95,
        "query": "RSV vaccine effectiveness adults 75+",
    },
    {
        "title": "Durability of RSV Vaccine Protection",
        "url": "https://www.nejm.org/doi/full/10.1056/NEJMoa2306000",
        "content": "Protection against severe disease was 82% in season one and waned over 24 months.",
        "score": 0.9,
        "query": "RSV vaccine protection duration waning",
    },
    {
        "title": "RSV immunisation programme update",
        "url": "http://pubmed.ncbi.nlm.nih.gov/12345678/",
        "content": "Observational data covering two seasons of follow-up.",
        "score": 0.8,
        "query": "RSV vaccine two season follow-up",
    },
]

TAVILY_ANSWER = "RSV vaccines are about 95% effective at preventing hospitalization in older adults."


def synthesis_prompt(sources=None, tavily_answers=None):
    return rp._build_synthesis_prompt(QUERY, sources if sources is not None else SOURCES, tavily_answers)


# ---------------------------------------------------------------------------
print("\n[1] No fake domain is offered as a citation example")

template = rp.SYNTHESIS_PROMPT
check("the template contains no literal domain.com placeholder",
      "domain.com" not in template,
      next((ln.strip() for ln in template.splitlines() if "domain.com" in ln), ""))

p = synthesis_prompt()
check("  ...so no assembled prompt offers one either", "domain.com" not in p)
check("the prompt still asks for a citation on every factual claim",
      "Cite EVERY factual claim" in p)
check("the citation form gives the model no label to copy",
      "[Source](URL)" in p and "DOMAIN" not in p,
      next((ln.strip() for ln in p.splitlines() if "Cite EVERY" in ln), ""))
check("the prompt forbids a URL that is not listed",
      re.search(r"never write a URL that is not listed", p, re.I) is not None)
check("the prompt confines the answer to what the sources support",
      re.search(r"Write only what the sources below support", p, re.I) is not None)
check("  ...and forbids attributing a claim to a body that is not a source",
      re.search(r"Never attribute a claim to an organisation or study that is not in the sources", p, re.I) is not None)
check("a citation without its URL is not acceptable either",
      re.search(r"only complete with its URL", p, re.I) is not None,
      next((ln.strip() for ln in p.splitlines() if "Cite EVERY" in ln), ""))


# ---------------------------------------------------------------------------
print("\n[2] The domain the renderer labels a link with")

_domain = getattr(rp, "_domain", None)
check("research_pipeline exposes a _domain() helper", callable(_domain))

if callable(_domain):
    cases = [
        ("https://www.cdc.gov/rsv/vaccines/older-adults.html", "cdc.gov"),
        ("http://pubmed.ncbi.nlm.nih.gov/12345678/", "pubmed.ncbi.nlm.nih.gov"),
        ("https://example.org:8443/a/b", "example.org"),
        ("https://WWW.CDC.GOV/x", "cdc.gov"),
        ("https://user:pw@internal.example/x", "internal.example"),
        ("https://www.nejm.org", "nejm.org"),
        ("not a url", "not a url"),
    ]
    for url, want in cases:
        got = _domain(url)
        check(f"  _domain({url!r}) -> {want!r}", got == want, repr(got))

context = rp._format_search_context(SOURCES)
citation_domains = [c["domain"] for c in rp._build_citations(SOURCES, QUERY)]

check("the URL is given verbatim, which is all the model has to copy",
      all(f"URL: {s['url']}" in context for s in SOURCES), context[:200])
check("the citation record carries the domain the renderer labels a link with",
      citation_domains == ["cdc.gov", "nejm.org", "pubmed.ncbi.nlm.nih.gov"], str(citation_domains))


# ---------------------------------------------------------------------------
print("\n[3] The search-engine summary is not presentable as a source")

p = synthesis_prompt(tavily_answers=[TAVILY_ANSWER])
check("the summary still reaches the model", TAVILY_ANSWER in p)
check("  ...labelled as something that must never be cited",
      re.search(r"never be cited", p, re.I) is not None,
      p[p.find("Quick context"):p.find("Quick context") + 240] if "Quick context" in p else "no summary block")
check("  ...and said to have no source record of its own",
      re.search(r"not a source", p, re.I) is not None)

check("no summary block at all when the search engine returned none",
      "Quick context" not in synthesis_prompt(tavily_answers=[]))


# ---------------------------------------------------------------------------
print("\n[4] A statistic reaches the model with the outcome it was measured for")

check("the prompt tells the model to keep the outcome, population and timeframe",
      re.search(r"outcome, population and timeframe", p, re.I) is not None)
check("  ...and not to narrow a combined outcome",
      re.search(r"never narrow a combined outcome", p, re.I) is not None)
check("  ...and asks for no closing summary, which restated statistics and narrowed them",
      "Key Takeaways" not in p,
      next((ln.strip() for ln in p.splitlines() if "Takeaways" in ln), ""))
check("the 'no hedging' rule no longer licenses dropping a source's qualifier",
      re.search(r"never drop a qualifier", p, re.I) is not None,
      next((ln.strip() for ln in p.splitlines() if "hedging" in ln), "no hedging line"))

check("the combined endpoint survives prompt assembly verbatim", COMBINED in p, p[:0])

long_source = [{**SOURCES[0], "content": f"{COMBINED}. " + " ".join(["filler"] * 500)}]
long_context = rp._format_search_context(long_source)
check("over-long content is still marked as truncated", long_context.rstrip().endswith("..."))
check("  ...and the statistic ahead of the cut survives it", COMBINED in long_context)


# ---------------------------------------------------------------------------
print("\n[5] The prompt the model actually receives, end to end")

seen = []


class FakeCompletions:
    async def create(self, **kw):
        seen.append(kw["messages"][-1]["content"])
        usage = NS(prompt_tokens=10, completion_tokens=5)
        if "search query optimizer" in kw["messages"][-1]["content"]:
            subs = ["rsv vaccine effectiveness 75+", "rsv vaccine protection duration"]
            return NS(choices=[NS(message=NS(content=json.dumps(subs)))], usage=usage)
        shown = re.findall(r"^URL: (\S+)$", kw["messages"][-1]["content"], re.M)
        answer = " ".join(f"A claim [Source]({u})." for u in shown) or "An answer."
        return NS(choices=[NS(message=NS(content=answer))], usage=usage)


async def _no_warm(n=4):
    return None


async def _fake_search(query, max_results=5):
    return {"query": query, "answer": TAVILY_ANSWER, "results": SOURCES, "success": True}


rp.openai_client = NS(chat=NS(completions=FakeCompletions()))
rp.warm_tavily_connections = _no_warm
rp._single_search = _fake_search

result = asyncio.run(rp.research_complete(QUERY))
sent = seen[-1]

check("the synthesis call is the one captured", "Comprehensive Research Response" in sent, sent[:120])
check("no fake domain reaches the model", "domain.com" not in sent)
check("the combined endpoint reaches the model", COMBINED in sent)
check("citations are still returned for the retrieved sources",
      [c["url"] for c in result["citations"]] == [s["url"] for s in SOURCES],
      str(result["citations"])[:200])


# ---------------------------------------------------------------------------
print("\n[6] A follow-up keeps the sources the conversation already has")

HISTORY = [
    {"role": "user", "content": QUERY, "citations": [], "metadata": {}},
    {"role": "assistant", "content": "An earlier answer.", "metadata": {}, "citations": [
        {"url": SOURCES[0]["url"], "tool": "search_web", "query": QUERY, "domain": "cdc.gov"},
        {"url": SOURCES[1]["url"], "tool": "search_web", "query": QUERY, "domain": "nejm.org"},
    ]},
    {"role": "user", "content": "and in Norway?", "citations": [], "metadata": {}},
    {"role": "assistant", "content": "A later answer.", "metadata": {}, "citations": [
        {"url": SOURCES[1]["url"], "tool": "search_web", "query": QUERY, "domain": "nejm.org"},
    ]},
]

class ReplyStream:
    def __init__(self, text):
        self.chunks = [
            NS(choices=[NS(delta=NS(content=text))], usage=None),
            NS(choices=[], usage=NS(prompt_tokens=10, completion_tokens=5)),
        ]

    def __aiter__(self):
        return self._gen()

    async def _gen(self):
        for chunk in self.chunks:
            yield chunk

    async def close(self):
        pass


class FollowupCompletions:
    reply = "An answer."

    async def create(self, **kw):
        if kw.get("stream"):
            return ReplyStream(self.reply)
        return NS(choices=[NS(message=NS(content=self.reply))], usage=NS(prompt_tokens=10, completion_tokens=5))


rp.openai_client = NS(chat=NS(completions=FollowupCompletions()))


def link(*sources):
    return " ".join(f"A claim [Source]({s['url']})." for s in sources)


async def _streamed(query, history):
    async for event in rp.handle_followup_stream(query, history):
        if event["type"] == "final":
            return event


def followup_urls(reply, history=HISTORY, stream=False):
    FollowupCompletions.reply = reply
    if stream:
        final = asyncio.run(_streamed("which one measured hospitalization alone?", history))
    else:
        final = asyncio.run(rp.handle_followup("which one measured hospitalization alone?", history))
    return [c["url"] for c in final["citations"]]


both = [SOURCES[0]["url"], SOURCES[1]["url"]]
carried = followup_urls(link(SOURCES[0], SOURCES[1]))

check("a follow-up answer carries the sources it links, not an empty list", carried == both, str(carried))
check("  ...deduped, so a source cited twice appears once", len(carried) == len(set(carried)), str(carried))
check("  ...and the streamed answer does the same", followup_urls(link(SOURCES[0], SOURCES[1]), stream=True) == both)
check("a source the answer does not link is not attached",
      followup_urls(link(SOURCES[1])) == [SOURCES[1]["url"]], str(followup_urls(link(SOURCES[1]))))
check("  ...for the streamed answer too",
      followup_urls(link(SOURCES[1]), stream=True) == [SOURCES[1]["url"]])
check("an answer that links nothing attaches no sources", followup_urls("It is not in the conversation.") == [])
check("  ...for the streamed answer too", followup_urls("It is not in the conversation.", stream=True) == [])
check("a link written as a variant of a source's URL still counts",
      followup_urls("A claim [Source](http://cdc.gov/rsv/vaccines/older-adults.html/).") == [SOURCES[0]["url"]])
check("a link to a URL no source has attaches nothing",
      followup_urls("A claim [Source](https://invented.example/x).") == [])
OLD_URL = "https://old.example/outside-the-window"
LONG_HISTORY = [
    {"role": "user", "content": "q0", "citations": [], "metadata": {}},
    {"role": "assistant", "content": "a0", "metadata": {}, "citations": [
        {"url": OLD_URL, "tool": "search_web", "query": QUERY, "domain": "old.example"},
    ]},
] + [
    msg
    for n in range(3)
    for msg in (
        {"role": "user", "content": f"q{n + 1}", "citations": [], "metadata": {}},
        {"role": "assistant", "content": f"a{n + 1}", "metadata": {}, "citations": [
            {"url": SOURCES[0]["url"], "tool": "search_web", "query": QUERY, "domain": "cdc.gov"},
        ]},
    )
]
windowed = followup_urls(f"{link(SOURCES[0])} A claim [Source]({OLD_URL}).", LONG_HISTORY)
check("a source from before the model's window is not attached to the answer",
      OLD_URL not in windowed and windowed == [SOURCES[0]["url"]], str(windowed))
check("a follow-up with no prior sources still returns a list",
      asyncio.run(rp.handle_followup("hi", [{"role": "user", "content": "hi"}]))["citations"] == [])


# ---------------------------------------------------------------------------
print("\n[7] Every URL the answer cites is in the citation list")

cited_urls = set(re.findall(r"\]\((https?://[^)\s]+)\)", result["output"]))
record_urls = {c["url"] for c in result["citations"]}
check("the pipeline's own answer links every source it was shown", len(cited_urls) == len(SOURCES), str(cited_urls))
check("every URL in that answer resolves to a returned source record", cited_urls <= record_urls,
      str(cited_urls - record_urls))

STRAY = result["output"] + " A third [Source](https://invented.example/x)."
stray_urls = set(re.findall(r"\]\((https?://[^)\s]+)\)", STRAY)) - record_urls
check("  ...and the same check catches one that does not",
      stray_urls == {"https://invented.example/x"}, str(stray_urls))


print("\n" + "=" * 60)
if failures:
    print(f"FAILED ({len(failures)}):")
    for f in failures:
        print("  -", f)
    sys.exit(1)
print("All citation integrity checks passed.")
