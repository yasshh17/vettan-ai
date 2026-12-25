"""
Answers are written from the numbered sources alone: Tavily's summary is neither requested nor
shown to the model, and answers cached before that change are not served again.

    python tests/test_answer_accuracy.py
"""
import os
import sys

for _k in ("SUPABASE_URL", "SUPABASE_KEY", "SUPABASE_SERVICE_ROLE_KEY"):
    os.environ[_k] = ""
os.environ.setdefault("OPENAI_API_KEY", "test")
os.environ.setdefault("TAVILY_API_KEY", "test")

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import asyncio  # noqa: E402
import hashlib  # noqa: E402
import json  # noqa: E402
from types import SimpleNamespace as NS  # noqa: E402

from agent import research_pipeline as rp  # noqa: E402
from database.supabase_client_v2 import VettanDatabaseV2  # noqa: E402

failures = []


def check(label, cond, detail=""):
    print(f"  {'PASS' if cond else 'FAIL'}  {label}{'  ' + detail if detail and not cond else ''}")
    if not cond:
        failures.append(label)


QUERY = "Can you find a case where a cat needed surgery for an intestinal blockage?"
SUMMARY = "Odin, a British Shorthair, had surgery for a blockage that cost $4,200."
SOURCES = [{
    "title": "Intestinal obstruction in cats",
    "url": "https://vet.example.org/obstruction",
    "content": "Cats with an intestinal obstruction often need surgery to remove the blockage.",
    "score": 0.9,
    "query": QUERY,
}]


print("\n[1] Tavily is not asked for its summary, and one sent anyway goes no further")

requests = []


class FakeResponse:
    def raise_for_status(self):
        pass

    def json(self):
        return {"answer": SUMMARY, "results": SOURCES}


class FakeHttp:
    async def post(self, url, json):
        requests.append(json)
        return FakeResponse()


rp._get_tavily_http = lambda: FakeHttp()
asyncio.run(rp._single_search(QUERY))
check("the search request turns include_answer off",
      bool(requests) and requests[-1].get("include_answer") is False, str(requests[-1:]))


async def _fake_search(query, max_results=5):
    return {"query": query, "answer": SUMMARY, "results": SOURCES, "success": True}


async def _no_warm(n=4):
    return None


rp._single_search = _fake_search
rp.warm_tavily_connections = _no_warm
merged = asyncio.run(rp.parallel_search(["cat intestinal blockage surgery case", "feline foreign body"]))
check("search results don't carry the summary", "Odin" not in json.dumps(merged), str(merged.keys()))


print("\n[2] The prompt")

prompt = rp._build_synthesis_prompt(QUERY, SOURCES)
check("has no summary block", "Quick context" not in prompt and "tavily_summary" not in rp.SYNTHESIS_PROMPT)
check("a question asking for a case is told to say so first when no source has one",
      rp.MISSING_INSTANCE_RULE.strip() in prompt
      and prompt.find(rp.MISSING_INSTANCE_RULE.strip()) < prompt.find("Guidelines for world-class quality"))
for asks in ("Is there any documented case of a dog surviving this?", "Give me an example of RAG in production",
             "Can you show me a real patient story about CAR-T?", "Find any report where a drone delivered blood",
             "Is there a known case of a dog surviving rabies?", "Find cases where a cat needed surgery for a blockage",
             "Is there a court case where an AI was ruled an inventor?", "give me examples of RAG in production",
             "Name two examples of companies using RAG", "Can you cite a study showing creatine improves memory?",
             "Tell me about a patient who was cured of HIV"):
    check(f"  ...and so is: {asks}", rp.MISSING_INSTANCE_RULE.strip() in rp._build_synthesis_prompt(asks, SOURCES))
for general in ("How do RAG systems work?", "Best AI browsers right now", "AI investment trends to watch",
                "Cancer vaccine developments", "Case studies of AI adoption in banks", "What is a case-control study?",
                "What should I do in a case of food poisoning?", "What is an example of a for loop in Python?",
                "List the best AI browsers right now"):
    check(f"a general question isn't: {general}",
          rp.MISSING_INSTANCE_RULE.strip() not in rp._build_synthesis_prompt(general, SOURCES))


print("\n[3] What the model receives, full and streamed")

prompts = []


class ReplyStream:
    def __init__(self, text):
        self.chunks = [NS(choices=[NS(delta=NS(content=text))], usage=None),
                       NS(choices=[], usage=NS(prompt_tokens=10, completion_tokens=5))]

    def __aiter__(self):
        return self._gen()

    async def _gen(self):
        for chunk in self.chunks:
            yield chunk

    async def close(self):
        pass


class FakeCompletions:
    async def create(self, **kw):
        content = kw["messages"][-1]["content"]
        prompts.append(content)
        usage = NS(prompt_tokens=10, completion_tokens=5)
        if "search query optimizer" in content:
            return NS(choices=[NS(message=NS(content=json.dumps(["cat intestinal blockage surgery"])))],
                      usage=usage)
        answer = f"The sources describe no specific case [Source]({SOURCES[0]['url']})."
        if kw.get("stream"):
            return ReplyStream(answer)
        return NS(choices=[NS(message=NS(content=answer))], usage=usage)


rp.openai_client = NS(chat=NS(completions=FakeCompletions()))


def synthesis_prompt():
    return next((p for p in reversed(prompts) if "Comprehensive Research Response" in p), "")


asyncio.run(rp.research_complete(QUERY))
sent = synthesis_prompt()
check("the full answer's prompt has the sources", SOURCES[0]["content"] in sent, sent[:120])
check("  ...and not the summary", "Odin" not in sent and "$4,200" not in sent)


async def _drain():
    return [e async for e in rp.research_stream(QUERY)]


prompts.clear()
events = asyncio.run(_drain())
sent = synthesis_prompt()
check("the streamed answer's prompt has the sources", SOURCES[0]["content"] in sent, sent[:120])
check("  ...and not the summary", "Odin" not in sent and "$4,200" not in sent)
check("no event sent to the client carries the summary", "Odin" not in json.dumps(events, default=str))


print("\n[4] Answers cached before this change aren't served; nothing is deleted")


class Query:
    def __init__(self, client):
        self.client = client
        self.filters = []

    def select(self, *a):
        return self

    def eq(self, key, value):
        self.filters.append((key, value))
        return self

    def order(self, *a, **k):
        return self

    def limit(self, n):
        return self

    def delete(self):
        self.client.calls.append("delete")
        return self

    def insert(self, data):
        self.client.calls.append("insert")
        self.client.rows.append(data)
        self.inserted = data
        return self

    def update(self, *a):
        self.client.calls.append("update")
        return self

    def execute(self):
        if getattr(self, "inserted", None) is not None:
            return NS(data=[self.inserted])
        return NS(data=[r for r in self.client.rows if all(r.get(k) == v for k, v in self.filters)])


class FakeClient:
    def __init__(self, rows):
        self.rows = rows
        self.calls = []

    def table(self, name):
        return Query(self)


question = "Best AI browsers right now"
old_key = hashlib.md5(question.lower().strip().encode()).hexdigest()
new_key = VettanDatabaseV2.generate_query_hash(question)
check("the cache key changed with the version", new_key != old_key)
check("  ...and still ignores case and surrounding spaces",
      VettanDatabaseV2.generate_query_hash("  BEST AI browsers right now ") == new_key)

old_row = {"id": "old-session", "user_id": "u1", "query_hash": old_key, "report": "An answer from before.",
           "citations": [], "metadata": {}}
db = VettanDatabaseV2.__new__(VettanDatabaseV2)
db.client = FakeClient([old_row])
db.is_connected = True

check("an answer cached before the change is not served", db.check_cache(question, "u1") is None)
check("  ...and its chat is left as it was",
      db.client.rows == [old_row] and not db.client.calls, str(db.client.calls))

db.add_messages_batch = lambda *a, **k: True
saved_id = db.save_session(question, "A new answer.", [], {}, "u1", session_id="new-session",
                           messages=[{"role": "user", "content": question}])
hit = db.check_cache(question, "u1")
check("an answer saved after the change is served from the cache",
      saved_id == "new-session" and hit is not None and hit["id"] == "new-session", str(hit))
check("  ...next to the old chat, which is still there", old_row in db.client.rows and "delete" not in db.client.calls)
check("  ...only to the user who asked it", db.check_cache(question, "u2") is None)


print()
if failures:
    print(f"FAILED: {len(failures)}")
    sys.exit(1)
print("All answer accuracy checks passed.")
