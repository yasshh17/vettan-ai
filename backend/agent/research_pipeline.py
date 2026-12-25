
import os
import re
import json
import time
import asyncio
import logging
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import AsyncIterator, List, Dict, Any, Optional
from urllib.parse import urlsplit

import httpx
from openai import AsyncOpenAI, DefaultAsyncHttpxClient, Timeout

from utils import observability
from utils.rate_limit import _env_float

logger = logging.getLogger(__name__)

# Longer than httpx's 5s default so back-to-back queries skip the TLS handshake.
_KEEPALIVE_SECONDS = 60.0

OPENAI_TIMEOUT = Timeout(60.0, connect=5.0)
DECOMPOSE_TIMEOUT = 15.0

# No retries: decompose, search and synthesis together must finish inside the research slot lease.
openai_client = AsyncOpenAI(
    api_key=os.getenv("OPENAI_API_KEY"),
    timeout=OPENAI_TIMEOUT,
    max_retries=0,
    http_client=DefaultAsyncHttpxClient(
        limits=httpx.Limits(
            max_connections=1000,
            max_keepalive_connections=100,
            keepalive_expiry=_KEEPALIVE_SECONDS
        )
    )
)

# Plain REST with a pooled client: the SDK opens a connection per call and has no timeout.
TAVILY_URL = "https://api.tavily.com/search"
TAVILY_INCLUDE_ANSWER = True    # Off was no faster and cited ~1 fewer source
TAVILY_CALL_TIMEOUT = 8.0
TAVILY_WAVE_DEADLINE = 6.0      # finished searches are kept when this expires

_tavily_http: Optional[httpx.AsyncClient] = None

# Analytics cost estimate. gpt-4o-mini list prices; a basic Tavily search is 1 credit.
OPENAI_INPUT_USD_PER_1M = _env_float("OPENAI_INPUT_USD_PER_1M", 0.15)
OPENAI_OUTPUT_USD_PER_1M = _env_float("OPENAI_OUTPUT_USD_PER_1M", 0.60)
TAVILY_USD_PER_SEARCH = _env_float("TAVILY_USD_PER_SEARCH", 0.008)


@dataclass
class _RunStats:
    input_tokens: int = 0
    output_tokens: int = 0
    missing_usage: bool = False
    decomposition_fallback: bool = False
    synthesis_error: bool = False

    def add_usage(self, usage: Any) -> None:
        if usage is None:
            self.missing_usage = True
            return
        self.input_tokens += getattr(usage, "prompt_tokens", 0) or 0
        self.output_tokens += getattr(usage, "completion_tokens", 0) or 0

    def cost_usd(self, searches: int) -> Optional[float]:
        # None rather than an undercount.
        if self.missing_usage:
            return None
        return round(
            self.input_tokens / 1_000_000 * OPENAI_INPUT_USD_PER_1M
            + self.output_tokens / 1_000_000 * OPENAI_OUTPUT_USD_PER_1M
            + searches * TAVILY_USD_PER_SEARCH,
            6,
        )


def _ms(seconds: Optional[float]) -> Optional[int]:
    return None if seconds is None else int(round(seconds * 1000))


def _get_tavily_http() -> httpx.AsyncClient:
    global _tavily_http
    if _tavily_http is None:
        _tavily_http = httpx.AsyncClient(
            limits=httpx.Limits(
                max_connections=50,
                max_keepalive_connections=20,
                keepalive_expiry=_KEEPALIVE_SECONDS
            ),
            timeout=httpx.Timeout(TAVILY_CALL_TIMEOUT, connect=5.0),
            headers={"Content-Type": "application/json"}
        )
    return _tavily_http


async def warm_tavily_connections(n: int = 4) -> None:
    """Open connections during decomposition so the search wave skips the handshakes. Costs no credits."""
    client = _get_tavily_http()

    async def _ping() -> None:
        try:
            await client.get("https://api.tavily.com/", timeout=5.0)
        except Exception:
            pass  # warming is best-effort

    await asyncio.gather(*[_ping() for _ in range(n)])


DECOMPOSITION_PROMPT = """You are a search query optimizer for a world-class research assistant.

Given a research question, generate exactly 3-4 focused search queries that together will provide comprehensive, multi-angle coverage of the topic.

Rules:
- Each query must target a DIFFERENT aspect, angle, or dimension of the topic
- Keep queries concise: 3-8 words each
- If the question is about recent or current developments, include the current year ({year}) in one query
- If the question names a year, use that year instead
- Do not add a year to questions about concepts or how something works
- Prioritize queries that will surface authoritative sources (academic, government, major news)
- Output ONLY a valid JSON array of strings, nothing else

Examples:
Input: "Cancer vaccine developments"
Output: ["mRNA cancer vaccine clinical trials {year}", "personalized cancer vaccine research progress", "cancer immunotherapy combination therapy results", "ARPA-H cancer vaccine funding"]

Input: "Best AI browsers in 2024"
Output: ["AI powered web browsers 2024 review", "Arc browser AI features", "Chrome Gemini AI integration", "AI browser comparison benchmark"]

Input: "How do RAG systems work?"
Output: ["RAG retrieval augmented generation architecture explained", "RAG system components vector database", "RAG vs fine tuning LLM comparison"]

Input: {query}
Output:"""


def _current_year() -> int:
    return datetime.now(timezone.utc).year


async def decompose_query(query: str, stats: Optional[_RunStats] = None) -> List[str]:
    """Split a query into 3-4 search queries, falling back to the original."""
    stats = stats or _RunStats()
    try:
        response = await openai_client.chat.completions.create(
            model="gpt-4o-mini",
            messages=[
                {"role": "user", "content": DECOMPOSITION_PROMPT.format(query=json.dumps(query), year=_current_year())}
            ],
            temperature=0.2,
            max_tokens=200,
            timeout=DECOMPOSE_TIMEOUT,
        )
        stats.add_usage(getattr(response, "usage", None))

        content = response.choices[0].message.content.strip()

        if "```" in content:
            content = content.split("```")[1].replace("json", "").strip()

        parsed = json.loads(content)

        if isinstance(parsed, list) and len(parsed) >= 2:
            return parsed[:4]
        elif isinstance(parsed, dict):
            for key in parsed:
                if isinstance(parsed[key], list):
                    return parsed[key][:4]

        logger.warning(f"Unexpected decomposition format: {type(parsed).__name__}")
        stats.decomposition_fallback = True
        return [query]

    except Exception as e:
        logger.warning(f"Query decomposition failed ({type(e).__name__}), using original query")
        stats.decomposition_fallback = True
        return [query]


async def _single_search(query: str, max_results: int = 5) -> Dict[str, Any]:
    # Same body the tavily-python SDK sends.
    payload = {
        "query": query,
        "search_depth": "basic",
        "topic": "general",
        "days": 2,
        "include_answer": TAVILY_INCLUDE_ANSWER,
        "include_raw_content": False,
        "max_results": max_results,
        "include_domains": None,
        "exclude_domains": None,
        "include_images": False,
        "api_key": os.getenv("TAVILY_API_KEY"),
        "use_cache": True,
    }
    try:
        response = await _get_tavily_http().post(TAVILY_URL, json=payload)
        response.raise_for_status()
        result = response.json()
        return {
            "query": query,
            "answer": result.get("answer", ""),
            "results": result.get("results", []),
            "success": True
        }
    except Exception as e:
        logger.error(f"Search failed: {type(e).__name__}")
        observability.capture(e)
        return {"query": query, "answer": "", "results": [], "success": False}


async def parallel_search(queries: List[str], max_results_per_query: int = 5) -> Dict[str, Any]:
    """Run searches concurrently; dedupe by URL and keep the top 8 by score."""
    tasks = [
        asyncio.create_task(_single_search(q, max_results_per_query))
        for q in queries
    ]

    done, pending = await asyncio.wait(tasks, timeout=TAVILY_WAVE_DEADLINE)
    if pending:
        logger.warning(
            f"Search deadline ({TAVILY_WAVE_DEADLINE}s): "
            f"{len(done)}/{len(tasks)} finished, dropping the rest"
        )
        for task in pending:
            task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)

    results = [
        task.result()
        for task in tasks
        if task in done and not task.cancelled() and task.exception() is None
    ]

    all_sources = []
    seen_urls = set()
    tavily_answers = []
    successful = 0

    for result in results:
        if isinstance(result, Exception) or not isinstance(result, dict):
            continue
        if result.get("success"):
            successful += 1
        if result.get("answer"):
            tavily_answers.append(result["answer"])

        for source in result.get("results", []):
            url = source.get("url", "")
            if url and url not in seen_urls:
                seen_urls.add(url)
                all_sources.append({
                    "title": source.get("title", ""),
                    "url": url,
                    "content": source.get("content", ""),
                    "score": source.get("score", 0),
                    "query": result.get("query", "")
                })

    all_sources.sort(key=lambda x: x.get("score", 0), reverse=True)

    return {
        "sources": all_sources[:5],
        "tavily_answers": tavily_answers,
        "successful_searches": successful,
        "total_searches": len(queries)
    }


SYNTHESIS_PROMPT = """You are Vettan, a world-class AI research assistant. Your research quality rivals ChatGPT, Claude, and Gemini. You provide comprehensive, deeply researched, well-cited answers.

Based on the search results below, write a thorough and authoritative response to the user's question.

Guidelines for world-class quality:
- Start with a concise overview paragraph summarizing the key findings
- Organise the answer under ## headings in sentence case, each on its own line starting with ##; never use bold or plain text where a heading belongs
- Keep every list item to a single line; never a bold lead-in followed by a paragraph
- Cite EVERY factual claim in this exact form: [Source](URL)
- Put the URL line of the source block you used in the parentheses, copied character for character
- A citation is only complete with its URL in parentheses; never write a URL that is not listed below
- Include specific facts, statistics, dates, numbers, and named entities from the sources
- Report every statistic with the outcome, population and timeframe the source measured it for; never narrow a combined outcome (for example "ED visits or hospitalization") to one of its parts
- If sources conflict, acknowledge both perspectives with their respective sources
- Write only what the sources below support. Where they do not answer part of the question, say so plainly instead of filling the gap from your own knowledge
- Never attribute a claim to an organisation or study that is not in the sources below, in the prose or in a citation
- Cover what the sources support — causes, current state, implications and outlook where they address them
- Write with authority and precision — avoid vague hedging like "it seems" or "perhaps", but never drop a qualifier the source attaches to a finding
- Be comprehensive but concise — never more than 500 words
- Do not end with a conclusion or summary section; stop when the content is covered
- Prioritize depth on the most important findings over breadth across all topics

{tavily_summary}

Search Results:
{search_context}

User Question: {query}

Comprehensive Research Response:"""


def _domain(url: str) -> str:
    host = (urlsplit(url).hostname or "").lower()
    if not host:
        return url
    return host[4:] if host.startswith("www.") else host


def _context_text(content: str) -> str:
    words = content.split()
    if len(words) > 400:
        return " ".join(words[:400]) + "..."
    return content


def _format_search_context(sources: List[Dict[str, Any]]) -> str:
    parts = []
    for i, source in enumerate(sources, 1):
        content = _context_text(source.get("content", ""))

        parts.append(
            f"[Source {i}] {source.get('title', 'Untitled')}\n"
            f"URL: {source.get('url', '')}\n"
            f"Content: {content}"
        )
    return "\n\n---\n\n".join(parts)


def _build_synthesis_prompt(
    query: str,
    sources: List[Dict[str, Any]],
    tavily_answers: List[str] = None
) -> str:
    tavily_summary = ""
    if tavily_answers:
        combined = " ".join(tavily_answers).strip()
        if combined:
            tavily_summary = (
                f"Quick context from search engine: {combined}\n\n"
                "(This summary is not a source: it has no URL and must never be cited. Use it only to "
                "orient yourself; every claim you write must come from, and cite, one of the numbered "
                "sources below.)"
            )

    return SYNTHESIS_PROMPT.format(
        search_context=_format_search_context(sources),
        tavily_summary=tavily_summary,
        query=query
    )


def _answer_sources(sources: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    return [
        {"url": s["url"], "title": s.get("title", ""), "excerpt": _context_text(s.get("content", ""))}
        for s in sources
    ]


def _build_citations(sources: List[Dict[str, Any]], query: str) -> List[Dict[str, Any]]:
    return [
        {
            "url": s["url"],
            "tool": "search_web",
            "query": s.get("query", query),
            "domain": _domain(s["url"])
        }
        for s in sources
    ]


async def synthesize(
    query: str,
    sources: List[Dict[str, Any]],
    tavily_answers: List[str] = None,
    stats: Optional[_RunStats] = None
) -> str:
    prompt = _build_synthesis_prompt(query, sources, tavily_answers)
    stats = stats or _RunStats()

    try:
        response = await openai_client.chat.completions.create(
            model="gpt-4o-mini",
            messages=[{"role": "user", "content": prompt}],
            temperature=0.3,
            max_tokens=1500
        )
        stats.add_usage(getattr(response, "usage", None))
        return response.choices[0].message.content

    except Exception as e:
        logger.error(f"Synthesis failed: {e}")
        stats.synthesis_error = True
        return f"Research synthesis encountered an error: {str(e)}"


async def synthesize_stream(
    query: str,
    sources: List[Dict[str, Any]],
    tavily_answers: List[str] = None,
    stats: Optional[_RunStats] = None
) -> AsyncIterator[str]:
    """synthesize(), streamed as text deltas."""
    prompt = _build_synthesis_prompt(query, sources, tavily_answers)

    stream = await openai_client.chat.completions.create(
        model="gpt-4o-mini",
        messages=[{"role": "user", "content": prompt}],
        temperature=0.3,
        max_tokens=1500,
        stream=True,
        # Usage comes in a last chunk with no choices.
        stream_options={"include_usage": True}
    )

    stats = stats or _RunStats()
    saw_usage = False
    try:
        async for chunk in stream:
            if getattr(chunk, "usage", None) is not None:
                saw_usage = True
                stats.add_usage(chunk.usage)
            if not chunk.choices:
                continue
            delta = chunk.choices[0].delta.content
            if delta:
                yield delta
    finally:
        # Closes the HTTP response if the client disconnects.
        await stream.close()
    if not saw_usage:
        stats.missing_usage = True


def _research_failure_stage(search_results: Dict[str, Any], stats: _RunStats, output: str) -> Optional[str]:
    if not search_results["sources"]:
        return "search" if search_results["successful_searches"] == 0 else "search_no_results"
    if stats.synthesis_error or not (output or "").strip():
        return "synthesis"
    return None


def _progress_analytics(
    stats: _RunStats,
    sub_queries: List[str],
    decomp_time: float,
    search_results: Optional[Dict[str, Any]] = None,
    search_time: Optional[float] = None,
) -> Dict[str, Any]:
    """Numbers so far, so an abandoned stream still gets recorded. Excludes synthesis."""
    searched = search_results is not None
    return {
        "pipeline": "stream_v1",
        "decomposition_latency_ms": _ms(decomp_time),
        "search_latency_ms": _ms(search_time),
        "subquery_count": len(sub_queries),
        "successful_search_count": search_results["successful_searches"] if searched else None,
        "total_search_count": search_results["total_searches"] if searched else None,
        "selected_source_count": len(search_results["sources"]) if searched else None,
        "decomposition_fallback": stats.decomposition_fallback,
        "input_tokens": stats.input_tokens,
        "output_tokens": stats.output_tokens,
        "estimated_cost_usd": stats.cost_usd(search_results["total_searches"] if searched else 0),
        "cost_partial": True,
    }


def _research_analytics(
    stats: _RunStats,
    sub_queries: List[str],
    search_results: Dict[str, Any],
    output: str,
    pipeline: str,
    decomp_time: float,
    search_time: float,
    synthesis_time: float,
    ttft: Optional[float] = None,
) -> Dict[str, Any]:
    """Ends up in analytics_events, so numbers only."""
    return {
        "pipeline": pipeline,
        "decomposition_latency_ms": _ms(decomp_time),
        "search_latency_ms": _ms(search_time),
        "synthesis_latency_ms": _ms(synthesis_time),
        "synthesis_ttft_ms": _ms(ttft),
        "subquery_count": len(sub_queries),
        "successful_search_count": search_results["successful_searches"],
        "total_search_count": search_results["total_searches"],
        "selected_source_count": len(search_results["sources"]),
        "decomposition_fallback": stats.decomposition_fallback,
        "input_tokens": stats.input_tokens,
        "output_tokens": stats.output_tokens,
        # Attempted, not successful: a search cut off at the deadline can still be billed.
        "estimated_cost_usd": stats.cost_usd(search_results["total_searches"]),
        "failure_stage": _research_failure_stage(search_results, stats, output),
    }


async def research_complete(query: str) -> Dict[str, Any]:
    """Decompose, search, synthesize. Returns {output, citations, metadata}."""
    start_time = time.time()
    stats = _RunStats()

    warm_task = asyncio.create_task(warm_tavily_connections(n=4))
    sub_queries = await decompose_query(query, stats)
    decomp_time = time.time() - start_time
    logger.info(f"[Pipeline] Decomposed in {decomp_time:.1f}s: {len(sub_queries)} sub-queries")
    if not warm_task.done():
        warm_task.cancel()  # warming is best-effort; never let it delay the search

    search_start = time.time()
    search_results = await parallel_search(queries=sub_queries, max_results_per_query=5)
    search_time = time.time() - search_start
    logger.info(
        f"[Pipeline] Search done in {search_time:.1f}s: "
        f"{search_results['successful_searches']}/{search_results['total_searches']} ok, "
        f"{len(search_results['sources'])} sources"
    )

    synthesis_start = time.time()

    if not search_results["sources"]:
        response_text = "I couldn't find relevant search results for your query. Please try rephrasing your question."
    else:
        response_text = await synthesize(
            query=query,
            sources=search_results["sources"],
            tavily_answers=search_results.get("tavily_answers", []),
            stats=stats
        )

    synthesis_time = time.time() - synthesis_start
    total_time = time.time() - start_time

    logger.info(
        f"[Pipeline] Complete: decomp={decomp_time:.1f}s, "
        f"search={search_time:.1f}s, synthesis={synthesis_time:.1f}s, "
        f"total={total_time:.1f}s"
    )

    citations = _build_citations(search_results["sources"], query)

    return {
        "output": response_text,
        "citations": citations,
        "metadata": {
            "total_time": round(total_time, 1),
            "sources_count": len(search_results["sources"]),
            "sub_queries": sub_queries,
            "pipeline": "parallel_v2",
            "timing": {
                "decomposition": round(decomp_time, 1),
                "search": round(search_time, 1),
                "synthesis": round(synthesis_time, 1)
            }
        },
        # main.py reads this for analytics; it never reaches the client.
        "analytics": _research_analytics(
            stats, sub_queries, search_results, response_text, "parallel_v2",
            decomp_time, search_time, synthesis_time
        ),
        "sources": _answer_sources(search_results["sources"]),
    }


async def research_stream(query: str) -> AsyncIterator[Dict[str, Any]]:
    """
    research_complete() as events:

        {"type": "stage",  "phase": "decomposed", "sub_queries": [...]}
        {"type": "sources", "citations": [...], "sources_count": n}
        {"type": "token",  "text": "..."}
        {"type": "final",  ...}  same payload as research_complete()
    """
    start_time = time.time()
    stats = _RunStats()

    warm_task = asyncio.create_task(warm_tavily_connections(n=4))
    sub_queries = await decompose_query(query, stats)
    decomp_time = time.time() - start_time
    logger.info(f"[Stream] Decomposed in {decomp_time:.1f}s: {len(sub_queries)} sub-queries")
    if not warm_task.done():
        warm_task.cancel()

    yield {
        "type": "stage",
        "phase": "decomposed",
        "sub_queries": sub_queries,
        "analytics": _progress_analytics(stats, sub_queries, decomp_time)
    }

    search_start = time.time()
    search_results = await parallel_search(queries=sub_queries, max_results_per_query=5)
    search_time = time.time() - search_start
    sources = search_results["sources"]
    citations = _build_citations(sources, query)
    logger.info(
        f"[Stream] Search done in {search_time:.1f}s: "
        f"{search_results['successful_searches']}/{search_results['total_searches']} ok, "
        f"{len(sources)} sources"
    )

    yield {
        "type": "sources",
        "citations": citations,
        "sources_count": len(sources),
        "analytics": _progress_analytics(stats, sub_queries, decomp_time, search_results, search_time)
    }

    synthesis_start = time.time()
    ttft = None
    parts: List[str] = []

    if not sources:
        response_text = "I couldn't find relevant search results for your query. Please try rephrasing your question."
        parts.append(response_text)
        yield {"type": "token", "text": response_text}
    else:
        async for delta in synthesize_stream(
            query=query,
            sources=sources,
            tavily_answers=search_results.get("tavily_answers", []),
            stats=stats
        ):
            if ttft is None:
                ttft = time.time() - synthesis_start
            parts.append(delta)
            yield {"type": "token", "text": delta}
        response_text = "".join(parts)

    synthesis_time = time.time() - synthesis_start
    total_time = time.time() - start_time

    logger.info(
        f"[Stream] Complete: decomp={decomp_time:.1f}s, "
        f"search={search_time:.1f}s, ttft={(ttft or 0):.1f}s, "
        f"synthesis={synthesis_time:.1f}s, total={total_time:.1f}s"
    )

    yield {
        "type": "final",
        "output": response_text,
        "citations": citations,
        "metadata": {
            "total_time": round(total_time, 1),
            "sources_count": len(sources),
            "sub_queries": sub_queries,
            "pipeline": "stream_v1",
            "timing": {
                "decomposition": round(decomp_time, 1),
                "search": round(search_time, 1),
                "synthesis": round(synthesis_time, 1),
                "ttft": round(ttft, 1) if ttft is not None else None
            }
        },
        "analytics": _research_analytics(
            stats, sub_queries, search_results, response_text, "stream_v1",
            decomp_time, search_time, synthesis_time, ttft
        ),
        "sources": _answer_sources(sources),
    }


FOLLOWUP_HISTORY_WINDOW = 6


def _build_followup_messages(
    query: str,
    conversation_history: List[Dict[str, str]]
) -> List[Dict[str, str]]:
    """conversation_history excludes `query`, which is appended last."""
    messages = [
        {
            "role": "system",
            "content": (
                "You are Vettan AI, a world-class research assistant. "
                "Answer the follow-up question based on the conversation context. "
                "Maintain the same comprehensive, well-cited quality. "
                "If the question requires new information not in the conversation, say so clearly."
            )
        }
    ]

    for msg in conversation_history[-FOLLOWUP_HISTORY_WINDOW:]:
        messages.append({
            "role": msg.get("role", "user"),
            "content": msg.get("content", "")
        })

    messages.append({"role": "user", "content": query})
    return messages


def _carried_citations(conversation_history: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """A follow-up does no retrieval of its own; it rests on the sources already in the thread."""
    carried: List[Dict[str, Any]] = []
    seen = set()
    for msg in conversation_history[-FOLLOWUP_HISTORY_WINDOW:]:
        if msg.get("role") != "assistant":
            continue
        for citation in msg.get("citations") or []:
            url = citation.get("url")
            if url and url not in seen:
                seen.add(url)
                carried.append(citation)
    return carried


_LINKED_URL = re.compile(r"\]\((https?://[^)\s]+)\)")


def _url_key(url: str) -> Optional[str]:
    """Mirrors normalizeUrl in frontend/src/lib/citation-url.ts."""
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        return None
    host = (parts.hostname or "").lower()
    host = host[4:] if host.startswith("www.") else host
    default_port = {"http": 80, "https": 443}.get(parts.scheme)
    port_part = f":{port}" if port and port != default_port else ""
    query = f"?{parts.query}" if parts.query else ""
    return f"{host}{port_part}{parts.path.rstrip('/')}{query}"


def _linked_sources(citations: List[Dict[str, Any]], output: str) -> List[Dict[str, Any]]:
    linked = {_url_key(url) for url in _LINKED_URL.findall(output or "")}
    return [c for c in citations if _url_key(c.get("url") or "") in linked]


def _followup_analytics(
    stats: _RunStats,
    output: str,
    pipeline: str,
    llm_time: float,
    ttft: Optional[float] = None,
) -> Dict[str, Any]:
    return {
        "pipeline": pipeline,
        "synthesis_latency_ms": _ms(llm_time),
        "synthesis_ttft_ms": _ms(ttft),
        "input_tokens": stats.input_tokens,
        "output_tokens": stats.output_tokens,
        "estimated_cost_usd": stats.cost_usd(searches=0),
        "failure_stage": "synthesis" if stats.synthesis_error or not (output or "").strip() else None,
    }


async def handle_followup(
    query: str,
    conversation_history: List[Dict[str, str]]
) -> Dict[str, Any]:
    """Answer a follow-up with one chat call instead of the full pipeline."""
    start_time = time.time()
    messages = _build_followup_messages(query, conversation_history)
    stats = _RunStats()

    try:
        response = await openai_client.chat.completions.create(
            model="gpt-4o-mini",
            messages=messages,
            temperature=0.3,
            max_tokens=1500
        )
        stats.add_usage(getattr(response, "usage", None))

        total_time = time.time() - start_time
        output = response.choices[0].message.content

        return {
            "output": output,
            "citations": _linked_sources(_carried_citations(conversation_history), output),
            "metadata": {
                "total_time": round(total_time, 1),
                "followup": True,
                "pipeline": "direct_llm"
            },
            "analytics": _followup_analytics(stats, output, "direct_llm", total_time)
        }

    except Exception as e:
        logger.error(f"Follow-up failed: {e}")
        stats.synthesis_error = True
        return {
            "output": f"Error handling follow-up: {str(e)}",
            "citations": [],
            "metadata": {"followup": True, "error": True},
            "analytics": _followup_analytics(stats, "", "direct_llm", time.time() - start_time)
        }


async def handle_followup_stream(
    query: str,
    conversation_history: List[Dict[str, str]]
) -> AsyncIterator[Dict[str, Any]]:
    """handle_followup() as "token" events, then a "final" event."""
    start_time = time.time()
    messages = _build_followup_messages(query, conversation_history)

    stream = await openai_client.chat.completions.create(
        model="gpt-4o-mini",
        messages=messages,
        temperature=0.3,
        max_tokens=1500,
        stream=True,
        # Usage comes in a last chunk with no choices.
        stream_options={"include_usage": True}
    )

    stats = _RunStats()
    saw_usage = False
    parts: List[str] = []
    ttft = None
    try:
        async for chunk in stream:
            if getattr(chunk, "usage", None) is not None:
                saw_usage = True
                stats.add_usage(chunk.usage)
            if not chunk.choices:
                continue
            delta = chunk.choices[0].delta.content
            if delta:
                if ttft is None:
                    ttft = time.time() - start_time
                parts.append(delta)
                yield {"type": "token", "text": delta}
    finally:
        await stream.close()

    if not saw_usage:
        stats.missing_usage = True

    total_time = time.time() - start_time
    logger.info(f"[Stream] Follow-up: ttft={(ttft or 0):.1f}s, total={total_time:.1f}s")

    output = "".join(parts)
    yield {
        "type": "final",
        "output": output,
        "citations": _linked_sources(_carried_citations(conversation_history), output),
        "metadata": {
            "total_time": round(total_time, 1),
            "followup": True,
            "pipeline": "direct_llm_stream",
            "timing": {"ttft": round(ttft, 1) if ttft is not None else None}
        },
        "analytics": _followup_analytics(stats, output, "direct_llm_stream", total_time, ttft)
    }