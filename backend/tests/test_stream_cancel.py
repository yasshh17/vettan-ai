"""
When a client disconnects from /api/research/stream, the answer is saved only if the disconnect
lands after the commit point (output moderation has returned and the save has been submitted),
and then exactly once. Voice mode relies on this when it is closed or cancelled mid-answer.

Drives the real ASGI app with a hand-written receive(), so Starlette's own disconnect handling
runs. No network: the pipeline, moderation and the database are faked.

    python tests/test_stream_cancel.py
"""
import os
import sys

for _k in ("SUPABASE_URL", "SUPABASE_KEY", "SUPABASE_SERVICE_ROLE_KEY", "ANALYTICS_ADMIN_USER_IDS", "REDIS_URL"):
    os.environ[_k] = ""
os.environ.setdefault("OPENAI_API_KEY", "test")
os.environ.setdefault("TAVILY_API_KEY", "test")
os.environ["RATE_LIMIT_ENABLED"] = "false"
os.environ["SPEND_GUARD_ENABLED"] = "false"
os.environ["MODERATION_ENABLED"] = "false"
os.environ["ANALYTICS_ENABLED"] = "true"

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import asyncio  # noqa: E402
import json  # noqa: E402
import threading  # noqa: E402

import main  # noqa: E402
from utils import analytics, moderation  # noqa: E402

failures = []


def check(label, cond, detail=""):
    print(f"  {'PASS' if cond else 'FAIL'}  {label}{'  ' + detail if detail and not cond else ''}")
    if not cond:
        failures.append(label)


ALICE = "11111111-1111-1111-1111-111111111111"
REPORT = "Fusion joins light nuclei and releases energy in the process. " * 4


class Gates:
    def __init__(self):
        self.pipeline_hold = False
        self.moderation_hold = False
        self.persist_hold = False
        self.reached = {}
        self.release = asyncio.Event()
        self.persist_started = threading.Event()
        self.persist_release = threading.Event()

    def mark(self, name):
        self.reached.setdefault(name, asyncio.Event()).set()

    async def wait_for(self, name):
        await self.reached.setdefault(name, asyncio.Event()).wait()


state = {"gates": None, "pipeline_runs": 0, "charges": 0, "persisted": [], "cache": {}}


async def fake_research_stream(query):
    state["pipeline_runs"] += 1
    gates = state["gates"]
    yield {"type": "stage", "phase": "searching", "sub_queries": [query]}
    yield {"type": "sources", "citations": [], "sources_count": 0}
    if gates.pipeline_hold:
        gates.mark("pipeline")
        await gates.release.wait()
    yield {"type": "token", "text": REPORT}
    yield {"type": "final", "output": REPORT, "citations": [], "metadata": {}, "analytics": {}}


async def fake_moderation(text, source, user_id=""):
    gates = state["gates"]
    if source == "output" and gates and gates.moderation_hold:
        gates.mark("moderation")
        await gates.release.wait()
    return moderation.CLEAN


def fake_persist(db, session_id, query, report, citations, metadata, messages, user_id, sources=None):
    gates = state["gates"]
    if gates.persist_hold:
        gates.persist_started.set()
        gates.persist_release.wait(5)
    state["persisted"].append({"session_id": session_id, "query": query, "messages": messages})
    state["cache"][query] = {"id": session_id, "user_id": user_id, "report": report, "citations": [], "metadata": {}}


real_charge = main._charge_request


async def counting_charge(user, kind):
    state["charges"] += 1
    return await real_charge(user, kind)


class FakeDB:
    is_connected = True
    schema_ready = True

    def check_schema(self):
        return True

    def check_cache(self, query, user_id):
        return state["cache"].get(query)


class CaptureStore:
    def __init__(self):
        self.rows = []
        self.lock = threading.Lock()

    def insert(self, row, user_id=None):
        with self.lock:
            self.rows.append(row)


main.research_stream = fake_research_stream
main.moderation.check = fake_moderation
main._persist_new_session = fake_persist
main._charge_request = counting_charge
main._db_for = lambda user: FakeDB()
main.app.dependency_overrides[main.get_current_user] = lambda: main.AuthedUser(id=ALICE, token="stub-token")


def sse_events(sent):
    body = b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body").decode()
    return [line[len("event: "):] for line in body.splitlines() if line.startswith("event: ")]


async def run(query, disconnect_after=None):
    """POST to the stream; once `disconnect_after` returns, the client goes away."""
    body = json.dumps({"query": query, "source": "voice"}).encode()
    gone = asyncio.Event()
    first = {"sent": False}
    sent = []

    async def receive():
        if not first["sent"]:
            first["sent"] = True
            return {"type": "http.request", "body": body, "more_body": False}
        await gone.wait()
        return {"type": "http.disconnect"}

    async def send(message):
        sent.append(message)

    scope = {
        "type": "http", "asgi": {"version": "3.0", "spec_version": "2.3"}, "http_version": "1.1",
        "method": "POST", "scheme": "http", "path": "/api/research/stream", "raw_path": b"/api/research/stream",
        "query_string": b"", "root_path": "", "client": ("127.0.0.1", 50000), "server": ("testserver", 80),
        "headers": [(b"host", b"testserver"), (b"content-type", b"application/json")],
    }
    task = asyncio.create_task(main.app(scope, receive, send))
    if disconnect_after:
        await disconnect_after()
        gone.set()
    await asyncio.wait_for(task, 5)
    if not disconnect_after:
        gone.set()
    return sent


def fresh(**holds):
    gates = Gates()
    for name, value in holds.items():
        setattr(gates, name, value)
    state["gates"] = gates
    store = CaptureStore()
    analytics.flush()
    analytics.store = store
    return gates, store


def failed_stages(store):
    analytics.flush(5)
    return [r["failure_stage"] for r in store.rows if r["event_type"] == "research_failed"]


async def scenario():
    print("\n[F1] Disconnect while the pipeline is still running")
    gates, store = fresh(pipeline_hold=True)
    sent = await run("what is fusion", lambda: gates.wait_for("pipeline"))
    gates.release.set()
    check("never persisted", state["persisted"] == [], str(state["persisted"]))
    check("no done event reached the client", "done" not in sse_events(sent), str(sse_events(sent)))
    check("research slot released", main._research_slots.in_flight() == 0)
    check("recorded as a client disconnect", failed_stages(store) == ["client_disconnect"], str(failed_stages(store)))

    print("\n[F5] The same question after an uncommitted turn is not a cache hit")
    runs = state["pipeline_runs"]
    fresh()
    sent = await run("what is fusion")
    check("pipeline ran again", state["pipeline_runs"] == runs + 1)
    check("  ...and this time it completed and saved once", len(state["persisted"]) == 1 and "done" in sse_events(sent))
    state["persisted"].clear()
    state["cache"].clear()

    print("\n[F2] Disconnect during output moderation")
    gates, store = fresh(moderation_hold=True)
    sent = await run("what is fission", lambda: gates.wait_for("moderation"))
    gates.release.set()
    check("never persisted", state["persisted"] == [], str(state["persisted"]))
    check("no done event", "done" not in sse_events(sent))
    check("research slot released", main._research_slots.in_flight() == 0)

    print("\n[F3] Disconnect while the save is running")
    gates, store = fresh(persist_hold=True)

    async def when_saving():
        await asyncio.to_thread(gates.persist_started.wait, 5)
        # Timed from the save's start, so the disconnect always lands while it's held.
        asyncio.get_running_loop().call_later(0.3, gates.persist_release.set)

    sent = await run("what is solar power", when_saving)
    for _ in range(50):
        if state["persisted"]:
            break
        await asyncio.sleep(0.05)
    check("persisted exactly once", len(state["persisted"]) == 1, str(len(state["persisted"])))
    check("  ...with both messages", len(state["persisted"][0]["messages"]) == 2 if state["persisted"] else False)
    check("no done event reached the client", "done" not in sse_events(sent), str(sse_events(sent)))
    check("research slot released", main._research_slots.in_flight() == 0)

    print("\n[F6] The same question after a committed turn is a free cache hit")
    runs, charges = state["pipeline_runs"], state["charges"]
    fresh()
    sent = await run("what is solar power")
    check("served from cache, pipeline not run", state["pipeline_runs"] == runs)
    check("  ...and not charged", state["charges"] == charges)
    check("  ...not saved again", len(state["persisted"]) == 1)
    check("  ...with a done event", "done" in sse_events(sent))

    print("\n[F4] Disconnect after done")
    state["persisted"].clear()
    fresh()
    sent = await run("what is wind power")
    check("done delivered", "done" in sse_events(sent))
    check("persisted once", len(state["persisted"]) == 1)
    check("research slot released", main._research_slots.in_flight() == 0)


asyncio.run(scenario())

print()
if failures:
    print(f"FAILED: {len(failures)} check(s)")
    for f in failures:
        print(f"  - {f}")
    sys.exit(1)
print("All stream cancellation checks passed.")
