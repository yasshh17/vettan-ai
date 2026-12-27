"""Vettan API: research, follow-ups, history and audio."""

from fastapi import FastAPI, HTTPException, Header, Depends, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field, StrictBool, StrictInt, StrictStr, StringConstraints
from typing import Annotated, List, Dict, Any, Literal, Optional, Union
from dataclasses import dataclass
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import asyncio
import hmac
import json
import math
import os
import threading
import time
import uuid
from dotenv import load_dotenv
import logging

load_dotenv()

logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)

# Has to run before the app is built.
from utils import observability
observability.init_sentry()

from agent.research_pipeline import (
    research_complete,
    handle_followup,
    research_stream,
    handle_followup_stream
)
from agent import evidence_map
from database.supabase_client_v2 import (
    get_database_v2,
    get_user_scoped_db,
    DuplicateSessionError,
)
from database.supabase_admin_client import get_admin_client
from audio.tts import get_tts, VettanTTS
from utils.rate_limit import (
    POLICIES,
    RESEARCH_SLOTS_GLOBAL,
    RESEARCH_SLOTS_PER_USER,
    ConcurrencySlots,
    InMemoryTokenBucketStore,
    RedisConcurrencySlots,
    RedisTokenBucketStore,
)
from utils.rate_limit_http import (
    InternalRouteGuard,
    RateLimitMiddleware,
    rate_limited,
    request_ip,
    warn_if_multiprocess,
)
from utils import (
    analytics, analytics_access, analytics_privacy, analytics_summary, audit, feedback, moderation, product_events,
    spend_guard,
)

logging.getLogger("uvicorn.access").addFilter(audit.RedactClientIP())

# Without Redis, limits are per process, so run a single worker.
_redis = None
if os.getenv("REDIS_URL", "").strip():
    import redis.asyncio as aioredis

    _redis_timeout = float(os.getenv("REDIS_TIMEOUT_SECONDS", "0.25"))
    _redis = aioredis.from_url(
        os.environ["REDIS_URL"].strip(),
        socket_timeout=_redis_timeout,
        socket_connect_timeout=_redis_timeout,
        health_check_interval=30,
        # Per worker. Keep workers x instances x this under the plan's connection limit.
        max_connections=int(os.getenv("REDIS_MAX_CONNECTIONS", "10")),
    )
    _rate_limit_store = RedisTokenBucketStore(_redis)
    # Caps concurrent research; the buckets limit rate, not how many run at once.
    _research_slots = RedisConcurrencySlots(
        _redis, per_key=RESEARCH_SLOTS_PER_USER, total=RESEARCH_SLOTS_GLOBAL
    )
    _map_slots = RedisConcurrencySlots(
        _redis, per_key=evidence_map.MAP_SLOTS_PER_USER, total=evidence_map.MAP_SLOTS_GLOBAL,
        key_prefix="mapslots:"
    )
else:
    _rate_limit_store = InMemoryTokenBucketStore()
    _research_slots = ConcurrencySlots(
        per_key=RESEARCH_SLOTS_PER_USER,
        total=RESEARCH_SLOTS_GLOBAL,
    )
    _map_slots = ConcurrencySlots(
        per_key=evidence_map.MAP_SLOTS_PER_USER,
        total=evidence_map.MAP_SLOTS_GLOBAL,
    )

# Daily spend caps. The token buckets limit rate, not total.
_spend_store = spend_guard.PostgresSpendStore(get_admin_client)

# TTS uses the sync OpenAI client and a long text is several calls in a row. Its own pool
# keeps that off the default executor, which auth and DB calls share. Extra requests queue.
_tts_executor = ThreadPoolExecutor(max_workers=4, thread_name_prefix="tts")

_TOO_MANY_IN_FLIGHT = (
    "Too many research requests in progress. Wait for the current one to finish."
)


@asynccontextmanager
async def lifespan(app: FastAPI):
    warn_if_multiprocess(logger, shared_store=_redis is not None)
    if _redis is not None:
        try:
            await _redis.ping()
            logger.info("Rate limits and research slots are shared through Redis")
        except Exception as e:
            logger.error(f"Redis is configured but unreachable ({e!r}); using per-process limits until it recovers")
            observability.capture(e)
    else:
        logger.info("REDIS_URL not set: rate limits are per process (single worker only)")
    logger.info(
        "Spend guard %s: user $%.2f/day, global $%.2f/day",
        "on" if spend_guard.ENABLED else "OFF",
        spend_guard.USER_DAILY_BUDGET_USD,
        spend_guard.GLOBAL_DAILY_BUDGET_USD,
    )
    if spend_guard.ENABLED and get_admin_client() is None:
        logger.error(
            "Spend guard is enabled but SUPABASE_SERVICE_ROLE_KEY is not configured. It fails "
            "closed, so research, follow-ups and audio will all return 503. Set the key, or "
            "SPEND_GUARD_ENABLED=false for local development only."
        )
    # Connect at startup so the first request doesn't pay for it.
    await asyncio.to_thread(get_database_v2)
    # In the background: a slow or down OpenAI shouldn't hold up boot.
    warm_up = asyncio.create_task(moderation.warm_up())
    analytics_maintenance = asyncio.create_task(analytics_privacy.run_forever())
    yield
    warm_up.cancel()
    analytics_maintenance.cancel()
    if _redis is not None:
        await _redis.aclose()


app = FastAPI(
    title="Vettan AI API",
    version="5.0.0",
    description="Enterprise AI Research Agent",
    lifespan=lifespan
)

cors_origins = os.getenv("CORS_ORIGINS", "http://localhost:3000").split(",")
# Staging only: Vercel gives every preview its own URL, so a fixed list can't cover them.
cors_origin_regex = os.getenv("CORS_ORIGIN_REGEX", "").strip() or None

# Must be added before CORSMiddleware: the last-added middleware is outermost, so
# CORS wraps this and its 429s keep their CORS headers. Covered in test_rate_limit.py.
app.add_middleware(
    RateLimitMiddleware,
    store=_rate_limit_store,
    policy=POLICIES["ip"],
    exempt_paths=("/", "/health"),
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_origin_regex=cors_origin_regex,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    # Cross-origin JS can only read response headers listed here.
    expose_headers=[
        "Retry-After",
        "X-RateLimit-Limit",
        "X-RateLimit-Remaining",
        "X-RateLimit-Reset",
        spend_guard.MARKER_HEADER,
        moderation.MARKER_HEADER,
    ],
)

# Outermost, so a browser request to an internal route never reaches CORS.
app.add_middleware(InternalRouteGuard, prefix="/api/internal/")

class ResearchRequest(BaseModel):
    # Bounded because input length drives OpenAI/Tavily cost.
    query: str = Field(..., min_length=1, max_length=2000)
    use_cache: bool = True
    session_id: Optional[str] = None
    is_followup: bool = False
    # How the question was entered. Analytics only.
    source: Literal["typed", "suggested", "voice"] = "typed"

class Message(BaseModel):
    id: str
    role: str
    content: str
    citations: Optional[List[Dict]] = []
    metadata: Optional[Dict] = {}
    created_at: str
    evidence_map: Optional[Dict[str, Any]] = Field(default=None, exclude_if=lambda v: v is None)

class ResearchResponse(BaseModel):
    output: str
    citations: List[Dict[str, Any]]
    metadata: Dict[str, Any]
    session_id: str
    messages: List[Message]

class AudioRequest(BaseModel):
    # Matches VettanTTS.RECOMMENDED_MAX; TTS is billed per character.
    text: str = Field(..., min_length=1, max_length=15000)
    voice: Literal["nova", "alloy", "echo", "fable", "onyx", "shimmer"] = "nova"
    # Voice mode speaks an answer in several calls and would hear the intro before each one.
    intro: bool = True

class UpdateSessionRequest(BaseModel):
    query: Optional[str] = None
    title: Optional[str] = None
    isFavorite: Optional[bool] = None
    is_favorite: Optional[bool] = None

# The token is kept so the database handle runs as this user and RLS applies too.
@dataclass(frozen=True)
class AuthedUser:
    id: str
    token: str


# Safe to share: auth.get_user() takes the token per call. PostgREST clients are per-caller.
_auth_client = None
_auth_client_lock = threading.Lock()


def _get_auth_client():
    global _auth_client
    if _auth_client is not None:
        return _auth_client

    with _auth_client_lock:
        if _auth_client is not None:
            return _auth_client

        from supabase import create_client

        url = os.getenv("SUPABASE_URL")
        key = os.getenv("SUPABASE_KEY")
        if not url or not key:
            return None

        _auth_client = create_client(url, key)
        return _auth_client


def _verify_access_token(authorization: Optional[str]) -> AuthedUser:
    """Validate a Bearer token with Supabase auth, or raise 401/503."""
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing or malformed Authorization header")

    token = authorization.split(" ", 1)[1].strip()
    if not token:
        raise HTTPException(status_code=401, detail="Missing access token")

    anon_client = _get_auth_client()
    if anon_client is None:
        raise HTTPException(status_code=503, detail="Auth is not configured on this server")

    try:
        response = anon_client.auth.get_user(token)
        if not response or not response.user:
            raise HTTPException(status_code=401, detail="Invalid or expired session")
        return AuthedUser(id=response.user.id, token=token)
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid or expired session")


async def get_current_user(request: Request, authorization: Optional[str] = Header(None)) -> AuthedUser:
    # get_user() blocks on the network; keep it off the event loop.
    try:
        user = await asyncio.to_thread(_verify_access_token, authorization)
    except HTTPException as e:
        if e.status_code == 401:
            audit.record("auth_failed", ip=request_ip(request), reason=e.detail, path=request.url.path)
        raise
    observability.set_user(user.id)
    return user


# get_current_user plus a per-user bucket. research and research/stream share one
# because the frontend falls back from the stream to the plain endpoint.

research_user = rate_limited(
    "research", get_current_user, _rate_limit_store,
    on_reject=lambda: analytics.record_blocked("rate_limit"),
)
audio_user = rate_limited("audio", get_current_user, _rate_limit_store)
read_user = rate_limited("read", get_current_user, _rate_limit_store)
write_user = rate_limited("write", get_current_user, _rate_limit_store)
account_user = rate_limited("account", get_current_user, _rate_limit_store)
events_user = rate_limited("events", get_current_user, _rate_limit_store)


def _gpc(http: Request) -> bool:
    # Global Privacy Control: the browser asks not to be tracked.
    return http.headers.get("sec-gpc", "").strip() == "1"


def _research_submitted(user: AuthedUser, request: ResearchRequest, http: Request, is_followup: bool) -> None:
    # Once accepted, so a stream that falls back to /api/research isn't counted twice.
    product_events.record(
        "research_submitted", user_id=user.id, gpc=_gpc(http),
        source=request.source, is_followup=is_followup,
    )


def _moderation_block(verdict: Any, request_type: str) -> HTTPException:
    # An outage fails closed but isn't a block.
    if not verdict.unavailable:
        analytics.record_blocked("moderation", request_type)
    return moderation.blocked("input", verdict)


async def _charge_request(user: AuthedUser, kind: str) -> Optional[spend_guard.Reservation]:
    try:
        return await spend_guard.charge(_spend_store, user.id, kind, spend_guard.cost_usd(kind))
    except HTTPException as e:
        if (e.headers or {}).get(spend_guard.MARKER_HEADER) != "unavailable":
            analytics.record_blocked("spend_limit", kind)
        raise


def _db_for(user: AuthedUser):
    """Database handle bound to this caller's JWT. Never falls back to an unscoped client."""
    return get_user_scoped_db(user.token)


# Saves finish before we respond, so the next request sees them whichever worker
# serves it. Responses reuse the saved message dicts, so ids match the rows.


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _sse(event: str, data: Dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data)}\n\n"


def _new_message(
    role: str,
    content: str,
    citations: Optional[List[Dict[str, Any]]] = None,
    metadata: Optional[Dict[str, Any]] = None,
    created_at: Optional[str] = None
) -> Dict[str, Any]:
    return {
        'id': str(uuid.uuid4()),
        'role': role,
        'content': content,
        'citations': citations or [],
        'metadata': metadata or {},
        'created_at': created_at or _now_iso()
    }


def _to_message(msg: Dict[str, Any]) -> Message:
    return Message(
        id=msg['id'],
        role=msg['role'],
        content=msg['content'],
        citations=msg.get('citations', []),
        metadata=msg.get('metadata', {}),
        created_at=msg['created_at']
    )


def _persist_new_session(
    db,
    session_id: str,
    query: str,
    report: str,
    citations: List[Dict[str, Any]],
    metadata: Dict[str, Any],
    messages: List[Dict[str, Any]],
    user_id: str,
    sources: Optional[List[Dict[str, Any]]] = None
) -> None:
    """Save a new session and its messages, retrying once. `db` must be the caller's scoped handle."""
    started = time.perf_counter()
    try:
        for attempt in (1, 2):
            try:
                saved = db.save_session(
                    query=query,
                    report=report,
                    citations=citations,
                    metadata=metadata,
                    user_id=user_id,
                    session_id=session_id,
                    messages=messages
                )
            except DuplicateSessionError:
                # Permanent, so don't retry.
                logger.error(
                    f"Session {session_id[:8]} not saved: this account already has that query"
                )
                return
            if saved:
                logger.info(f"[DB] saved session {session_id[:8]} ({time.perf_counter() - started:.2f}s)")
                _save_answer_sources(db, session_id, messages, sources, user_id)
                return
            if attempt == 1:
                logger.warning(f"Save of session {session_id[:8]} failed, retrying once")
                time.sleep(1.0)
        logger.error(f"Save of session {session_id[:8]} failed after retry; answer was returned but not persisted")
    except Exception as e:
        logger.error(f"Save of session {session_id[:8]} crashed: {e}")
        observability.capture(e)


async def _map_states(db, session_id: Optional[str], user_id: str, messages: List[Dict[str, Any]],
                      saved: bool = True) -> Dict[str, Dict[str, Any]]:
    if not evidence_map.ENABLED:
        return {}
    answers = [m for m in messages if m.get('role') == 'assistant']
    sourced, rows = None, {}
    needs_read = any(not (m.get('metadata') or {}).get('is_followup') for m in answers)
    if saved and needs_read and db and db.is_connected and session_id:
        sourced, rows = await asyncio.to_thread(db.evidence_map_states, session_id, user_id)
    return {m['id']: evidence_map.message_state(m, sourced, rows) for m in answers}


def _map_field(states: Dict[str, Dict[str, Any]], message_id: str) -> Dict[str, Any]:
    return {"evidence_map": states[message_id]} if message_id in states else {}


def _save_answer_sources(
    db,
    session_id: str,
    messages: List[Dict[str, Any]],
    sources: Optional[List[Dict[str, Any]]],
    user_id: str
) -> None:
    if not evidence_map.ENABLED or not sources:
        return
    answer = next((m for m in messages if m.get('role') == 'assistant'), None)
    if answer is None:
        return
    try:
        if not db.add_message_sources(session_id, answer['id'], sources, user_id):
            logger.warning(f"Sources for session {session_id[:8]} not saved; it can't be mapped")
    except Exception as e:
        logger.warning(f"Saving sources for session {session_id[:8]} crashed: {type(e).__name__}")
        observability.capture(e)


def _persist_followup(
    db,
    session_id: str,
    messages: List[Dict[str, Any]],
    user_id: str
) -> None:
    """Save a follow-up's messages, retrying once."""
    started = time.perf_counter()
    try:
        for attempt in (1, 2):
            if db.add_messages_batch(session_id, messages, user_id, touch_session=True):
                logger.info(f"[DB] saved follow-up in session {session_id[:8]} ({time.perf_counter() - started:.2f}s)")
                return
            if attempt == 1:
                logger.warning(f"Save of follow-up in session {session_id[:8]} failed, retrying once")
                time.sleep(1.0)
        logger.error(f"Save of follow-up in session {session_id[:8]} failed after retry; answer was returned but not persisted")
    except Exception as e:
        logger.error(f"Save of follow-up in session {session_id[:8]} crashed: {e}")
        observability.capture(e)


@app.get("/")
async def root():
    return {"status": "Vettan AI Backend", "version": "5.0.0"}

@app.get("/health")
async def health_check():
    try:
        db = get_database_v2()
        db_status = db.is_connected if db else False
        schema_ready = bool(db and db.schema_ready)
        # Re-probe so a migration applied since startup shows up without a restart.
        if db and db_status and not schema_ready:
            schema_ready = await asyncio.to_thread(db.check_schema)
    except Exception:
        db_status = False
        schema_ready = False

    # Wrong schema counts as degraded: saves fail and history reads empty.
    # account_deletion_configured is informational and doesn't affect status.
    return {
        "status": "healthy" if (db_status and schema_ready) else "degraded",
        "database": db_status,
        "schema_ready": schema_ready,
        "account_deletion_configured": get_admin_client() is not None,
        # The smoke test waits for this to match the commit it is checking.
        "commit": os.getenv("RENDER_GIT_COMMIT") or None,
        **(
            {}
            if schema_ready
            else {"detail": "research_sessions.user_id missing - apply supabase/migrations/0001_add_user_id.sql"}
        ),
    }


async def _require_schema(db) -> None:
    """503 if the user_id schema is missing, rather than running paid work that can't be saved."""
    if db is None or db.schema_ready:
        return

    # Re-probe so an applied migration takes effect without a restart.
    if await asyncio.to_thread(db.check_schema):
        logger.info("Schema became ready - migration applied; resuming normal service")
        return

    raise HTTPException(
        status_code=503,
        detail=(
            "Database schema is not ready: research_sessions.user_id is missing. "
            "Apply supabase/migrations/ in order: 0001_add_user_id.sql, "
            "0002_backfill_legacy_sessions.sql, 0003_enable_rls.sql, "
            "0004_scope_query_hash_unique.sql."
        ),
    )


async def _cached_session(db, query: str, user_id: str) -> Optional[Dict[str, Any]]:
    """A usable cached session for this user, or None."""
    if not db:
        return None
    try:
        db_started = time.perf_counter()
        cached = await asyncio.to_thread(db.check_cache, query, user_id)
        logger.info(f"[DB] check_cache {time.perf_counter() - db_started:.2f}s")
    except Exception as e:
        logger.warning(f"Cache check failed: {e}")
        observability.capture(e)
        return None
    if not cached:
        return None
    if cached.get('user_id') != user_id:
        # check_cache filters by user already; a hit hands out its session id.
        logger.error("Cache returned a session owned by another user - discarding")
        return None
    report = cached.get('report', '')
    if not (report and len(report) > 100 and 'stopped due to' not in report.lower()):
        return None
    # Failed runs saved before main.py checked for synthesis errors.
    if report.startswith("Research synthesis encountered an error"):
        return None
    return cached


@app.post("/api/research", response_model=ResearchResponse)
async def research(
    request: ResearchRequest,
    http: Request,
    user: AuthedUser = Depends(research_user)
):
    """
    Research or follow-up, non-streaming. Follow-ups use chat with history instead of
    re-running the pipeline. Every DB call is scoped to the caller.
    """
    # Same slots as the stream endpoint, since the frontend falls back to this one.
    request_type = "followup" if request.session_id and request.is_followup else "research"
    if not await _research_slots.try_acquire(user.id):
        audit.record("inflight_rejected", user_id=user.id)
        analytics.record_blocked("rate_limit", request_type)
        raise HTTPException(status_code=429, detail=_TOO_MANY_IN_FLIGHT)

    track = analytics.RequestTracker(user.id, request_type, "sync")
    try:
        db = _db_for(user)
        await _require_schema(db)
        request_started = time.perf_counter()
        request_started_iso = _now_iso()

        # Before the cache and the charge: nothing paid runs on a flagged query.
        verdict = await moderation.check(request.query, "input", user.id)
        if verdict.flagged:
            raise _moderation_block(verdict, request_type)

        logger.info("="*60)
        logger.info(f"REQUEST: {len(request.query)} chars")
        logger.info(f"Session: {request.session_id[:8] if request.session_id else 'NEW'}")
        logger.info(f"Follow-up: {request.is_followup}")
        logger.info("="*60)
        
        if request.session_id and request.is_followup:
            logger.info(f"Processing follow-up in session: {request.session_id[:8]}")
            
            if not db or not db.is_connected:
                track.failed("history")
                raise HTTPException(status_code=503, detail="Database required for follow-ups")

            logger.info(f"Loading conversation history...")
            db_started = time.perf_counter()
            conversation_history = await asyncio.to_thread(
                db.get_conversation_history, request.session_id, user.id
            )
            logger.info(f"[DB] get_conversation_history {time.perf_counter() - db_started:.2f}s")

            # Empty also means "not yours"; same 404 so ids can't be probed.
            if not conversation_history:
                logger.error(f"No history found for session: {request.session_id[:8]}")
                track.failed("history")
                raise HTTPException(status_code=404, detail="Conversation not found")

            user_msg = _new_message('user', request.query, created_at=request_started_iso)

            logger.info(f"Context prepared with {len(conversation_history[-6:])} recent messages")

            await _charge_request(user, "followup")
            _research_submitted(user, request, http, is_followup=True)

            track.stage = "synthesis"
            # Earlier messages only: handle_followup appends the question itself.
            result = await handle_followup(
                query=request.query,
                conversation_history=conversation_history
            )

            # The output is an error message here; don't save it as an answer.
            if (result.get('analytics') or {}).get('failure_stage') == "synthesis":
                track.failed("synthesis", analytics=result.get('analytics'))
                raise HTTPException(status_code=500, detail="Failed to process research request")

            ai_content = result['output']
            citations = result.get('citations', [])

            track.stage = "moderation_output"
            verdict = await moderation.check(ai_content, "output", user.id)
            if verdict.flagged:
                track.failed("moderation_output", analytics=result.get('analytics'))
                raise moderation.blocked("output", verdict)
            track.stage = "internal"

            metadata = result.get('metadata', {})

            assistant_msg = _new_message(
                'assistant',
                ai_content,
                citations=citations,
                metadata={
                    **metadata,
                    'is_followup': True
                }
            )

            await asyncio.to_thread(
                _persist_followup, db, request.session_id, [user_msg, assistant_msg], user.id
            )

            formatted_messages = [
                _to_message(msg) for msg in conversation_history + [user_msg, assistant_msg]
            ]
            states = await _map_states(
                db, request.session_id, user.id, conversation_history + [user_msg, assistant_msg]
            )
            for m in formatted_messages:
                m.evidence_map = states.get(m.id)

            track.outcome(result.get('analytics'))
            logger.info(f"[Request] follow-up total {time.perf_counter() - request_started:.2f}s")
            logger.info("="*60)
            logger.info(f"FOLLOW-UP COMPLETE: Returning {len(formatted_messages)} messages")
            logger.info("="*60)
            
            return ResearchResponse(
                output=ai_content,
                citations=citations,
                metadata={
                    **metadata,
                    'is_followup': True,
                    'message_count': len(formatted_messages)
                },
                session_id=request.session_id,
                messages=formatted_messages
            )
        
        logger.info("NEW conversation")

        cached_result = await _cached_session(db, request.query, user.id) if request.use_cache else None
        if cached_result:
            logger.info("CACHE HIT - Valid result")
            result = {
                'output': cached_result['report'],
                'citations': cached_result.get('citations', []),
                'metadata': {
                    **cached_result.get('metadata', {}),
                    'from_cache': True,
                    'session_id': cached_result.get('id')
                }
            }

        is_new_session = not cached_result
        if is_new_session:
            await _charge_request(user, "research")
            _research_submitted(user, request, http, is_followup=False)
            track.stage = "pipeline"
            result = await research_complete(request.query)
            # The output is an error message here; saving it would also cache it for this query.
            if (result.get('analytics') or {}).get('failure_stage') == "synthesis":
                track.failed("synthesis", analytics=result.get('analytics'))
                raise HTTPException(status_code=500, detail="Failed to process research request")
            track.stage = "moderation_output"
            verdict = await moderation.check(result.get('output', ''), "output", user.id)
            if verdict.flagged:
                track.failed("moderation_output", analytics=result.get('analytics'))
                raise moderation.blocked("output", verdict)
            track.stage = "internal"
            session_id = str(uuid.uuid4())
        else:
            _research_submitted(user, request, http, is_followup=False)
            session_id = result.get('metadata', {}).get('session_id')

        output = result.get('output', '')

        # Nulls stripped to match what save_session stores.
        user_msg = _new_message('user', request.query, created_at=request_started_iso)
        assistant_msg = _new_message(
            'assistant',
            output,
            citations=[
                {k: v for k, v in cite.items() if v is not None}
                for cite in result.get('citations', [])
            ],
            metadata={k: v for k, v in result.get('metadata', {}).items() if v is not None}
        )
        formatted_messages = [_to_message(user_msg), _to_message(assistant_msg)]

        saved = is_new_session and bool(db and db.is_connected) and len(output) > 100
        if is_new_session:
            if saved:
                await asyncio.to_thread(
                    _persist_new_session,
                    db,
                    session_id,
                    request.query,
                    output,
                    result.get('citations', []),
                    dict(result.get('metadata', {})),
                    [user_msg, assistant_msg],
                    user.id,
                    result.get('sources')
                )
            else:
                logger.warning("Result not saved (database unavailable or output too short)")
            result['metadata']['session_id'] = session_id
            track.outcome(result.get('analytics'))
        else:
            track.cache_hit(selected_source_count=len(result.get('citations', [])))

        states = await _map_states(db, session_id, user.id, [assistant_msg], saved)
        formatted_messages[1].evidence_map = states.get(assistant_msg['id'])

        logger.info(f"Session: {session_id[:8]}")
        logger.info(f"[Request] new query total {time.perf_counter() - request_started:.2f}s")
        logger.info("="*60)
        logger.info(f"NEW CONVERSATION COMPLETE: {len(formatted_messages)} messages")
        logger.info("="*60)
        
        return ResearchResponse(
            output=result['output'],
            citations=result.get('citations', []),
            metadata=result.get('metadata', {}),
            session_id=session_id,
            messages=formatted_messages
        )
        
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"CRITICAL ERROR: {e}")
        observability.capture(e)
        import traceback
        traceback.print_exc()
        raise HTTPException(status_code=500, detail="Failed to process research request")
    finally:
        track.finish()
        _research_slots.release(user.id)

@app.post("/api/research/stream")
async def research_stream_endpoint(
    request: ResearchRequest,
    http: Request,
    user: AuthedUser = Depends(research_user)
):
    """
    Streaming /api/research. SSE events:

        stage   {phase, sub_queries}
        sources {citations}
        token   {text}
        done    {session_id, user_message_id, assistant_message_id, citations, metadata}
        error   {message}
        blocked {message}   answer withheld by moderation; drop what was streamed
    """
    db = _db_for(user)
    await _require_schema(db)
    request_started = time.perf_counter()
    request_started_iso = _now_iso()
    is_followup = bool(request.session_id and request.is_followup)

    logger.info("=" * 60)
    logger.info(f"STREAM REQUEST: {len(request.query)} chars")
    logger.info(f"Session: {request.session_id[:8] if request.session_id else 'NEW'} | Follow-up: {is_followup}")
    logger.info("=" * 60)

    # Moderation goes first: a flagged query gets no slot, no charge and no search.
    # Before the charge: a cached answer is free, even for a user at their limit.
    moderated = moderation.check(request.query, "input", user.id)
    if not is_followup and request.use_cache:
        verdict, cached = await asyncio.gather(
            moderated, _cached_session(db, request.query, user.id)
        )
    else:
        verdict, cached = await moderated, None
    if verdict.flagged:
        raise _moderation_block(verdict, "followup" if is_followup else "research")

    # Not a yield dependency: its teardown runs before the stream starts.
    if not await _research_slots.try_acquire(user.id):
        audit.record("inflight_rejected", user_id=user.id)
        analytics.record_blocked("rate_limit", "followup" if is_followup else "research")
        raise HTTPException(status_code=429, detail=_TOO_MANY_IN_FLIGHT)

    # Charge before streaming so a rejection is a real 429/503, not an SSE error.
    # Refunded on early exit.
    reservation = None
    if not cached:
        spend_kind = "followup" if is_followup else "research"
        try:
            reservation = await _charge_request(user, spend_kind)
        except BaseException:
            # The generator's finally won't run, so release the slot here.
            _research_slots.release(user.id)
            raise

    track = analytics.RequestTracker(
        user.id, "followup" if is_followup else "research", "stream", started=request_started
    )
    _research_submitted(user, request, http, is_followup)

    async def event_stream():
        saved = False
        try:
            if is_followup:
                track.stage = "history"
                if not db or not db.is_connected:
                    track.failed("history")
                    await spend_guard.refund(_spend_store, reservation)
                    yield _sse("error", {"message": "Database required for follow-ups"})
                    return

                db_started = time.perf_counter()
                history = await asyncio.to_thread(
                    db.get_conversation_history, request.session_id, user.id
                )
                logger.info(f"[DB] get_conversation_history {time.perf_counter() - db_started:.2f}s")

                # Empty also covers "owned by someone else" — see /api/research.
                if not history:
                    logger.error(f"No history found for session: {request.session_id[:8]}")
                    track.failed("history")
                    await spend_guard.refund(_spend_store, reservation)
                    yield _sse("error", {"message": "Conversation not found"})
                    return

                user_msg = _new_message('user', request.query, created_at=request_started_iso)

                final = None
                track.stage = "synthesis"
                async for event in handle_followup_stream(
                    query=request.query,
                    conversation_history=history
                ):
                    if event["type"] == "token":
                        track.mark_first_token()
                        yield _sse("token", {"text": event["text"]})
                    elif event["type"] == "final":
                        final = event

                if not final:
                    track.failed("synthesis")
                    yield _sse("error", {"message": "No response generated"})
                    return

                track.stage = "moderation_output"
                verdict = await moderation.check(final["output"], "output", user.id)
                if verdict.flagged:
                    track.failed("moderation_output", analytics=final.get("analytics"))
                    # Not "error": the frontend retries errors on /api/research, paying again.
                    yield _sse("blocked", {"message": moderation.message("output", verdict)})
                    return
                track.stage = "internal"

                metadata = {**final["metadata"], "is_followup": True}
                assistant_msg = _new_message(
                    'assistant', final["output"],
                    citations=final["citations"], metadata=metadata
                )

                await asyncio.to_thread(
                    _persist_followup, db, request.session_id, [user_msg, assistant_msg], user.id
                )
                saved = True

                track.outcome(final.get("analytics"))
                logger.info(f"[Request] streamed follow-up total {time.perf_counter() - request_started:.2f}s")
                states = await _map_states(db, request.session_id, user.id, [assistant_msg])
                yield _sse("done", {
                    "session_id": request.session_id,
                    "user_message_id": user_msg['id'],
                    "user_created_at": user_msg['created_at'],
                    "assistant_message_id": assistant_msg['id'],
                    "assistant_created_at": assistant_msg['created_at'],
                    "citations": final["citations"],
                    "metadata": metadata,
                    **_map_field(states, assistant_msg['id'])
                })
                return

            if cached:
                logger.info("CACHE HIT - streaming cached result")
                citations = cached.get('citations', [])
                metadata = {
                    **cached.get('metadata', {}),
                    'from_cache': True,
                    'session_id': cached.get('id')
                }
                yield _sse("sources", {"citations": citations, "sources_count": len(citations)})
                track.mark_first_token()
                yield _sse("token", {"text": cached['report']})
                track.cache_hit(selected_source_count=len(citations))
                logger.info(f"[Request] cached stream total {time.perf_counter() - request_started:.2f}s")
                cached_answer = {"id": str(uuid.uuid4()), "role": "assistant", "metadata": metadata}
                states = await _map_states(db, cached.get('id'), user.id, [cached_answer], saved=False)
                yield _sse("done", {
                    "session_id": cached.get('id'),
                    "user_message_id": str(uuid.uuid4()),
                    "user_created_at": request_started_iso,
                    "assistant_message_id": cached_answer['id'],
                    "assistant_created_at": _now_iso(),
                    "citations": citations,
                    "metadata": metadata,
                    **_map_field(states, cached_answer['id'])
                })
                return

            session_id = str(uuid.uuid4())
            final = None

            track.stage = "decomposition"
            async for event in research_stream(request.query):
                kind = event["type"]
                if kind == "token":
                    track.mark_first_token()
                    yield _sse("token", {"text": event["text"]})
                elif kind == "stage":
                    track.stage = "search"
                    track.update_progress(event.get("analytics"))
                    yield _sse("stage", {"phase": event["phase"], "sub_queries": event["sub_queries"]})
                elif kind == "sources":
                    track.stage = "synthesis"
                    track.update_progress(event.get("analytics"))
                    yield _sse("sources", {
                        "citations": event["citations"],
                        "sources_count": event["sources_count"]
                    })
                elif kind == "final":
                    final = event

            if not final:
                track.failed("synthesis")
                yield _sse("error", {"message": "No response generated"})
                return

            track.stage = "moderation_output"
            verdict = await moderation.check(final["output"], "output", user.id)
            if verdict.flagged:
                track.failed("moderation_output", analytics=final.get("analytics"))
                yield _sse("blocked", {"message": moderation.message("output", verdict)})
                return
            track.stage = "internal"

            output = final["output"]
            metadata = {**final["metadata"], "session_id": session_id}

            user_msg = _new_message('user', request.query, created_at=request_started_iso)
            assistant_msg = _new_message(
                'assistant', output,
                citations=[
                    {k: v for k, v in cite.items() if v is not None}
                    for cite in final["citations"]
                ],
                metadata={k: v for k, v in metadata.items() if v is not None}
            )

            if db and db.is_connected and len(output) > 100:
                await asyncio.to_thread(
                    _persist_new_session,
                    db, session_id, request.query, output,
                    final["citations"], dict(metadata),
                    [user_msg, assistant_msg], user.id,
                    final.get("sources")
                )
                saved = True
            else:
                logger.warning("Streamed result not saved (database unavailable or output too short)")

            track.outcome(final.get("analytics"))
            logger.info(f"[Request] streamed new query total {time.perf_counter() - request_started:.2f}s")
            states = await _map_states(db, session_id, user.id, [assistant_msg], saved)
            yield _sse("done", {
                "session_id": session_id,
                "user_message_id": user_msg['id'],
                "user_created_at": user_msg['created_at'],
                "assistant_message_id": assistant_msg['id'],
                "assistant_created_at": assistant_msg['created_at'],
                "citations": final["citations"],
                "metadata": metadata,
                **_map_field(states, assistant_msg['id'])
            })

        except asyncio.CancelledError:
            # Client disconnected; don't save a truncated answer.
            logger.info(f"Stream aborted by client after {time.perf_counter() - request_started:.2f}s (nothing saved)")
            track.failed("client_disconnect")
            raise
        except Exception as e:
            logger.error(f"STREAM ERROR: {e}")
            observability.capture(e)
            import traceback
            traceback.print_exc()
            track.failed(track.stage)
            if not saved:
                yield _sse("error", {"message": "Failed to process research request"})
        finally:
            # Also runs on GeneratorExit when the client disconnects.
            track.finish("client_disconnect")
            _research_slots.release(user.id)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no"   # don't let a proxy buffer the stream
        }
    )


@app.get("/api/history/{session_id}/messages")
async def get_session_messages(
    session_id: str,
    user: AuthedUser = Depends(read_user)
):
    """Messages in a session owned by the caller."""
    try:
        logger.info(f"Fetching messages for session: {session_id[:8]}")

        db = _db_for(user)
        if not db or not db.is_connected:
            raise HTTPException(status_code=503, detail="Database not connected")

        messages = await asyncio.to_thread(db.get_conversation_history, session_id, user.id)

        if not messages:
            logger.warning(f"No messages found for: {session_id[:8]}")
            return {"session_id": session_id, "messages": [], "count": 0}
        
        logger.info(f"Found {len(messages)} messages")
        
        formatted_messages = [
            {
                "id": msg['id'],
                "role": msg['role'],
                "content": msg['content'],
                "citations": msg.get('citations', []),
                "metadata": msg.get('metadata', {}),
                "created_at": msg['created_at']
            }
            for msg in messages
        ]
        
        states = await _map_states(db, session_id, user.id, formatted_messages)
        for m in formatted_messages:
            m.update(_map_field(states, m['id']))

        return {
            "session_id": session_id,
            "messages": formatted_messages,
            "count": len(formatted_messages)
        }
        
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Message fetch failed: {e}")
        observability.capture(e)
        raise HTTPException(status_code=500, detail="Failed to fetch messages")

@app.post("/api/audio")
async def generate_audio(
    request: AudioRequest,
    http: Request,
    user: AuthedUser = Depends(audio_user)
):
    """Text to speech. Authenticated because it spends OpenAI credits."""
    try:
        if not request.text:
            raise HTTPException(status_code=400, detail="No text provided")
        
        logger.info(f"🎙️ Generating audio: {len(request.text)} chars, voice: {request.voice}")
        
        tts = get_tts()
        speech_text = tts.prepare_text_for_speech(request.text, intro=request.intro)
        if not speech_text:
            raise HTTPException(status_code=400, detail="Nothing to read aloud")

        # The client sends this text, so it isn't necessarily an answer we generated.
        verdict = await moderation.check(speech_text, "audio", user.id)
        if verdict.flagged:
            raise moderation.blocked("audio", verdict)

        # Long text costs several calls. Charge the extra to the bucket without gating,
        # so the next request is the one that gets limited.
        extra_calls = math.ceil(len(speech_text) / VettanTTS.SAFE_CHUNK_SIZE) - 1
        if extra_calls > 0:
            await _rate_limit_store.consume(f"audio:{user.id}", POLICIES["audio"], cost=extra_calls)

        # Per character: estimate_cost() caps at RECOMMENDED_MAX, chunked TTS doesn't.
        await spend_guard.charge(
            _spend_store,
            user.id,
            "audio",
            spend_guard.audio_cost_usd(len(speech_text)),
            units=len(speech_text),
        )

        audio_bytes = await asyncio.get_running_loop().run_in_executor(
            _tts_executor, tts.generate_audio, speech_text, request.voice
        )
        
        if not audio_bytes:
            raise HTTPException(status_code=500, detail="Audio generation failed")
        product_events.record("audio_generated", user_id=user.id, gpc=_gpc(http))
        
        import base64
        audio_b64 = base64.b64encode(audio_bytes).decode('utf-8')
        cost = tts.estimate_cost(speech_text)
        
        logger.info(f"Audio generated: {len(audio_bytes)} bytes")
        
        return {
            "audio": audio_b64,
            "cost": cost,
            "length_chars": len(speech_text),
            "voice": request.voice,
            "format": "mp3"
        }
        
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Audio generation failed: {e}")
        observability.capture(e)
        raise HTTPException(status_code=500, detail="Failed to generate audio")

@app.get("/api/history")
async def get_history(
    limit: int = Query(50, ge=1, le=100),
    user: AuthedUser = Depends(read_user)
):
    """The caller's recent sessions."""
    try:
        logger.info(f"📚 Fetching history: limit={limit}")

        db = _db_for(user)
        # An empty list must mean "no history", never "the query failed".
        await _require_schema(db)
        if db and db.is_connected:
            sessions = await asyncio.to_thread(db.get_recent_sessions, user.id, limit=limit)
            mapped = None
            if evidence_map.ENABLED:
                try:
                    mapped = await asyncio.wait_for(asyncio.to_thread(
                        db.sessions_with_maps, [s["id"] for s in sessions]
                    ), timeout=_MAP_MARKS_TIMEOUT)
                except asyncio.TimeoutError:
                    logger.warning("Reading which chats have maps timed out")

            formatted_sessions = [
                {
                    "id": s["id"],
                    "query": s["query"],
                    "created_at": s["created_at"],
                    "is_favorite": s.get("is_favorite", False),
                    **({} if mapped is None else {"has_map": s["id"] in mapped})
                }
                for s in sessions
            ]
            
            logger.info(f"Retrieved {len(formatted_sessions)} sessions")
            return {"sessions": formatted_sessions}
        
        logger.warning("Database not connected")
        return {"sessions": []}

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"History fetch failed: {e}")
        observability.capture(e)
        raise HTTPException(status_code=500, detail="Failed to fetch history")

@app.get("/api/history/{session_id}")
async def get_session(
    session_id: str,
    http: Request,
    user: AuthedUser = Depends(read_user)
):
    """A session and all its messages. Someone else's session is a 404, same as a missing one."""
    try:
        logger.info("="*60)
        logger.info(f"GET SESSION: {session_id[:8]}")
        logger.info("="*60)

        db = _db_for(user)
        if not db or not db.is_connected:
            raise HTTPException(status_code=503, detail="Database not connected")

        session_data = await asyncio.to_thread(db.get_session_by_id, session_id, user.id)
        if not session_data:
            logger.error(f"Session not found or not owned: {session_id[:8]}")
            raise HTTPException(status_code=404, detail="Session not found")

        logger.info("Session found")
        product_events.record("chat_opened", user_id=user.id, gpc=_gpc(http))

        messages = await asyncio.to_thread(db.get_conversation_history, session_id, user.id)
        
        if not messages:
            logger.warning(f"No messages found for session: {session_id[:8]}")
            messages = []
        else:
            # Log the count only; message bodies are user content.
            logger.info(f"Loaded {len(messages)} messages from database")
        
        formatted_messages = [
            {
                "id": msg['id'],
                "role": msg['role'],
                "content": msg['content'],
                "citations": msg.get('citations', []),
                "metadata": msg.get('metadata', {}),
                "created_at": msg['created_at']
            }
            for msg in messages
        ]
        
        states = await _map_states(db, session_id, user.id, formatted_messages)
        for m in formatted_messages:
            m.update(_map_field(states, m['id']))

        logger.info("="*60)
        logger.info(f"RETURNING {len(formatted_messages)} messages to frontend")
        logger.info("="*60)

        return {
            "output": session_data.get("report", ""),
            "citations": session_data.get("citations", []),
            "metadata": session_data.get("metadata", {}),
            "session_id": session_id,
            "messages": formatted_messages
        }
        
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Session fetch failed: {e}")
        observability.capture(e)
        import traceback
        traceback.print_exc()
        raise HTTPException(status_code=500, detail="Failed to fetch session")

@app.patch("/api/history/{session_id}")
@app.put("/api/history/{session_id}")
async def update_session(
    session_id: str,
    request: UpdateSessionRequest,
    http: Request,
    user: AuthedUser = Depends(write_user)
):
    """Rename or favorite one of the caller's sessions."""
    try:
        logger.info(f"✏️ Updating session: {session_id[:8]}")

        db = _db_for(user)
        if not db or not db.is_connected:
            raise HTTPException(status_code=503, detail="Database not connected")
        
        new_title = request.query or request.title
        is_favorite = request.is_favorite if request.is_favorite is not None else request.isFavorite
        
        if not new_title and is_favorite is None:
            raise HTTPException(status_code=400, detail="Must provide title or favorite status")
        
        update_data = {}
        if new_title:
            update_data['query'] = new_title
            logger.info(f"New title: {len(new_title)} chars")
        if is_favorite is not None:
            update_data['is_favorite'] = is_favorite
            logger.info(f"Favorite: {is_favorite}")
        
        success = await asyncio.to_thread(db.update_session, session_id, update_data, user.id)

        # False covers both "no such session" and "not yours".
        if not success:
            raise HTTPException(status_code=404, detail="Session not found")
        
        logger.info(f"Session updated successfully")
        if new_title:
            product_events.record("chat_renamed", user_id=user.id, gpc=_gpc(http))
        if is_favorite is not None:
            product_events.record("chat_favorited", user_id=user.id, gpc=_gpc(http), favorite=is_favorite)
        
        return {
            "success": True,
            "message": "Session updated",
            "session_id": session_id,
            "updates": update_data
        }
        
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Update failed: {e}")
        observability.capture(e)
        raise HTTPException(status_code=500, detail="Failed to update session")

class DeleteAccountRequest(BaseModel):
    password: str = Field(..., min_length=1, max_length=1024)


def _password_matches(user_id: str, password: str) -> bool:
    """
    True if `password` is the current password of auth user `user_id`.

    Checked server-side by signing in with a throwaway client, so a stolen
    access token alone can't delete the account. The throwaway session is
    revoked straight away (scope "local" only touches that one session).
    """
    from supabase import create_client

    url = os.getenv("SUPABASE_URL")
    key = os.getenv("SUPABASE_KEY")
    admin_client = get_admin_client()
    if not url or not key or not admin_client:
        raise HTTPException(status_code=503, detail="Account deletion is not configured on this server")

    email = admin_client.auth.admin.get_user_by_id(user_id).user.email
    if not email:
        return False

    # Fresh client per call: sign-in stores a session on the client, so the
    # shared verification client must never be used for this.
    probe = create_client(url, key)
    try:
        response = probe.auth.sign_in_with_password({"email": email, "password": password})
    except Exception:
        return False

    matched = bool(response and response.user and response.user.id == user_id)
    try:
        probe.auth.sign_out({"scope": "local"})
    except Exception:
        pass
    return matched


@app.delete("/api/account")
async def delete_account(body: DeleteAccountRequest, user: AuthedUser = Depends(account_user)):
    """
    Delete the authenticated user's account.

    Requires the user's current password in the request body: a valid access
    token proves a session exists, not that its owner is the one asking.

    Chats go at once. If linked analytics can't be erased yet, returns 202: the
    account stays disabled, and the maintenance task finishes the deletion.
    Sessions created before 0001_add_user_id.sql have user_id NULL, belong to
    nobody, and are unaffected.
    """
    user_id = user.id

    admin_client = get_admin_client()
    if not admin_client:
        raise HTTPException(status_code=503, detail="Account deletion is not configured on this server")

    if not await asyncio.to_thread(_password_matches, user_id, body.password):
        raise HTTPException(status_code=403, detail="Incorrect password")

    try:
        logger.info(f"Deleting account: {user_id[:8]}...")
        status = await asyncio.to_thread(
            analytics_privacy.delete_account, user_id, user.token, admin_client
        )
        if status == "pending":
            return JSONResponse(status_code=202, content={"success": True, "status": "pending"})
        logger.info(f"Account deleted: {user_id[:8]}...")
        audit.record("account_deleted", user_id=user_id)
        return {"success": True, "status": "deleted", "message": "Account deleted"}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Account deletion failed for user {user_id[:8]}...: {e}")
        observability.capture(e)
        import traceback
        traceback.print_exc()
        raise HTTPException(status_code=500, detail="Failed to delete account")


class ConsentRequest(BaseModel):
    granted: bool
    source: Literal["signup", "prompt", "settings"]
    wording_version: str = Field(..., min_length=1, max_length=32)


def _require_privacy_store() -> None:
    if get_admin_client() is None:
        raise HTTPException(status_code=503, detail="Analytics settings are not available on this server")


@app.get("/api/analytics/consent")
async def get_analytics_consent(user: AuthedUser = Depends(read_user)):
    _require_privacy_store()
    try:
        return await asyncio.to_thread(analytics_privacy.consent_status, user.id)
    except Exception as e:
        logger.error(f"Consent read failed: {type(e).__name__}")
        observability.capture(e)
        raise HTTPException(status_code=500, detail="Failed to read analytics settings")


@app.put("/api/analytics/consent")
async def set_analytics_consent(body: ConsentRequest, user: AuthedUser = Depends(write_user)):
    _require_privacy_store()
    try:
        return await asyncio.to_thread(
            analytics_privacy.change_consent, user.id, body.granted, body.wording_version, body.source
        )
    except analytics_privacy.ConsentConflict:
        raise HTTPException(status_code=409, detail="Your earlier usage history is still being deleted")
    except Exception as e:
        logger.error(f"Consent change failed: {type(e).__name__}")
        observability.capture(e)
        raise HTTPException(status_code=500, detail="Failed to save analytics settings")


@app.post("/api/analytics/consent/notice")
async def ack_analytics_consent_notice(user: AuthedUser = Depends(write_user)):
    _require_privacy_store()
    try:
        return await asyncio.to_thread(analytics_privacy.ack_notice, user.id)
    except Exception as e:
        logger.error(f"Consent notice failed: {type(e).__name__}")
        observability.capture(e)
        raise HTTPException(status_code=500, detail="Failed to update analytics settings")


_PropKey = Annotated[str, StringConstraints(max_length=40)]
_PropValue = Union[StrictBool, StrictInt, Annotated[StrictStr, StringConstraints(max_length=40)]]


class ProductEventIn(BaseModel):
    event: str = Field(..., max_length=40)
    props: Dict[_PropKey, _PropValue] = Field(default_factory=dict, max_length=8)
    visit_id: Optional[str] = Field(None, max_length=36)


class ProductEventsRequest(BaseModel):
    events: List[ProductEventIn] = Field(..., max_length=product_events.MAX_BATCH)


@app.post("/api/events")
async def record_product_events(body: ProductEventsRequest, http: Request, user: AuthedUser = Depends(events_user)):
    """
    Usage events from the browser. The coded ID comes from the token, never the body.
    stop tells the tracker nothing will be stored, so it can stop sending.
    """
    events = [
        clean for clean in (product_events.build_event(e.event, e.props, e.visit_id) for e in body.events)
        if clean is not None
    ]
    try:
        stored = await asyncio.to_thread(product_events.write, user.id, events, gpc=_gpc(http))
    except Exception as e:
        logger.warning(f"Product events not recorded: {type(e).__name__}")
        return {"stored": 0, "stop": False}
    if stored is None:
        return {"stored": 0, "stop": True}
    return {"stored": stored, "stop": bool(events) and stored == 0}


def _health_token_matches(authorization: Optional[str]) -> bool:
    if not authorization or not authorization.startswith("Bearer "):
        return False
    presented = authorization[len("Bearer "):].strip().encode()
    tokens = (os.getenv("PURGE_HEALTH_TOKEN", "").strip(), os.getenv("PURGE_HEALTH_TOKEN_PREVIOUS", "").strip())
    # No short-circuit, so timing can't tell the two apart.
    results = [bool(t) and hmac.compare_digest(presented, t.encode()) for t in tokens]
    return any(results)


async def _analytics_health_report() -> Dict[str, Any]:
    """Shared by the purge-health endpoint and the admin dashboard."""
    now = datetime.now(timezone.utc)
    try:
        health = await asyncio.to_thread(analytics_privacy.store.health)
        found = analytics_privacy.problems(health, now)
    except Exception as e:
        logger.warning(f"Analytics health read failed: {type(e).__name__}")
        health, found = {}, ["health_check_failed"]
    return {
        "ok": not found,
        "urgent": "erasure_urgent" in found,
        "problems": found,
        "pending_erasures": health.get("pending_erasures"),
        "last_purge_at": health.get("last_purge_at"),
        "key_states": health.get("key_states") or {},
    }


@app.get("/api/internal/analytics/purge-health", include_in_schema=False)
async def analytics_purge_health(request: Request, authorization: Optional[str] = Header(None)):
    """Server to server, for purge-check.yml. Every refusal is a 404."""
    decision = await _rate_limit_store.consume(f"internal:{request_ip(request)}", POLICIES["internal"])
    if not decision.allowed or not _health_token_matches(authorization):
        raise HTTPException(status_code=404, detail="Not Found")

    report = await _analytics_health_report()
    report.pop("key_states")
    return JSONResponse(headers={"Cache-Control": "no-store"}, content=report)


@app.get("/api/admin/analytics/summary")
async def analytics_summary_endpoint(
    request: Request,
    days: int = Query(7, ge=1, le=90),
    user: AuthedUser = Depends(read_user)
):
    """Aggregate metrics for the last `days` UTC days. Admins only, and every read is logged."""
    if user.id.lower() not in analytics.admin_ids():
        audit.record("admin_denied", user_id=user.id, ip=request_ip(request), path=request.url.path)
        raise HTTPException(status_code=403, detail="Not allowed")

    admin_client = get_admin_client()
    if admin_client is None:
        raise HTTPException(status_code=503, detail="Analytics is not configured on this server")

    # Logged before the read, so a failed build still counts as an access.
    try:
        await asyncio.to_thread(analytics_access.record, admin_client, user.id, "summary", {"days": days})
    except analytics_access.AccessLogUnavailable as e:
        logger.error(f"Analytics access log unavailable: {e}")
        observability.alert("Analytics access log unavailable; the dashboard is refusing reads. "
                            "See docs/analytics-operations.md.")
        raise HTTPException(status_code=503, detail="Access logging unavailable")

    try:
        summary = await asyncio.to_thread(analytics_summary.build_summary, admin_client, days)
    except Exception as e:
        logger.error(f"Analytics summary failed: {type(e).__name__}")
        observability.capture(e)
        raise HTTPException(status_code=500, detail="Failed to build analytics summary")
    summary["health"] = await _analytics_health_report()
    return JSONResponse(headers={"Cache-Control": "no-store"}, content=summary)


class FeedbackRequest(BaseModel):
    session_id: uuid.UUID
    message_id: uuid.UUID
    rating: Optional[Literal["up", "down"]] = None
    is_followup: bool = False


async def _require_owned_session(user: AuthedUser, session_id: str) -> None:
    db = _db_for(user)
    if not db or not await asyncio.to_thread(db.owns_session, session_id, user.id):
        raise HTTPException(status_code=404, detail="Session not found")


def _feedback_client():
    admin_client = get_admin_client()
    if admin_client is None:
        raise HTTPException(status_code=503, detail="Feedback is not configured on this server")
    return admin_client


@app.put("/api/feedback")
async def set_feedback(body: FeedbackRequest, user: AuthedUser = Depends(write_user)):
    """Rate an answer in one of the caller's sessions. A null rating clears it."""
    session_id = str(body.session_id)
    await _require_owned_session(user, session_id)
    admin_client = _feedback_client()
    try:
        await asyncio.to_thread(
            feedback.set_rating, admin_client, user.id, session_id,
            str(body.message_id), body.rating, body.is_followup
        )
    except Exception as e:
        logger.error(f"Feedback save failed: {type(e).__name__}")
        observability.capture(e)
        raise HTTPException(status_code=500, detail="Failed to save feedback")
    return {"success": True, "rating": body.rating}


@app.get("/api/feedback")
async def get_feedback(session_id: uuid.UUID, user: AuthedUser = Depends(read_user)):
    """The caller's ratings in one of their sessions, by message id."""
    session_id = str(session_id)
    await _require_owned_session(user, session_id)
    admin_client = _feedback_client()
    try:
        ratings = await asyncio.to_thread(feedback.ratings_for_session, admin_client, user.id, session_id)
    except Exception as e:
        logger.error(f"Feedback fetch failed: {type(e).__name__}")
        observability.capture(e)
        raise HTTPException(status_code=500, detail="Failed to fetch feedback")
    return {"ratings": ratings}


class EvidenceMapRequest(BaseModel):
    session_id: uuid.UUID
    message_id: uuid.UUID


_MAP_FAILED = "Couldn't build the map. You weren't charged."
_NO_MAP = "Too little of this answer is backed by its sources to make a map. You weren't charged."
_MAP_BUSY = "Another map is still being built. Try again in a minute."
_STAGE_WRITE_TIMEOUT = 3.0
_MAP_MARKS_TIMEOUT = 2.0
_MAPS_UNAVAILABLE = "Evidence maps aren't available right now."
_TOO_MANY_ATTEMPTS = "This map couldn't be built after 3 tries. You can try again in 24 hours."


def _require_evidence_map() -> None:
    if not evidence_map.ENABLED:
        raise HTTPException(status_code=404, detail="Not Found")


def _map_refusal(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message})


def _map_payload(row: Dict[str, Any]) -> Dict[str, Any]:
    status = evidence_map.map_status(row)
    payload = {
        "status": status,
        "map": evidence_map.public_map(row.get("map")) if status == "ready" else None,
        "error": row.get("error") if status == "failed" else None,
    }
    if status == "no_map":
        payload.update(reason=row.get("error"), message=_NO_MAP)
    if status == "building":
        payload["stage"] = (row.get("map") or {}).get("stage") or "reading"
    return payload


def _question_and_answer(history: List[Dict[str, Any]], message_id: str):
    for i, msg in enumerate(history):
        if msg.get("id") != message_id:
            continue
        if msg.get("role") != "assistant":
            return None, None
        question = next(
            (m for m in reversed(history[:i]) if m.get("role") == "user"), None
        )
        return (question or {}).get("content", ""), msg
    return None, None


@app.get("/api/evidence-map/enabled")
async def evidence_map_enabled(user: AuthedUser = Depends(read_user)):
    return {"enabled": evidence_map.ENABLED}


@app.get("/api/evidence-map")
async def get_evidence_map(
    session_id: uuid.UUID,
    message_id: uuid.UUID,
    user: AuthedUser = Depends(read_user)
):
    _require_evidence_map()
    db = _db_for(user)
    if not db or not db.is_connected:
        raise HTTPException(status_code=503, detail="Database not connected")
    row = await asyncio.to_thread(db.get_evidence_map, str(session_id), str(message_id), user.id)
    if not row:
        raise HTTPException(status_code=404, detail="Map not found")
    return _map_payload(row)


@app.post("/api/evidence-map")
async def build_evidence_map(body: EvidenceMapRequest, user: AuthedUser = Depends(research_user)):
    _require_evidence_map()
    session_id, message_id = str(body.session_id), str(body.message_id)
    db = _db_for(user)
    if not db or not db.is_connected:
        raise HTTPException(status_code=503, detail="Database not connected")

    history = await asyncio.to_thread(db.get_conversation_history, session_id, user.id)
    question, answer = _question_and_answer(history, message_id)
    if answer is None:
        raise HTTPException(status_code=404, detail="Message not found")
    if (answer.get("metadata") or {}).get("is_followup"):
        raise _map_refusal(409, "no_sources_of_its_own", "A follow-up has no sources of its own to map.")

    existing = await asyncio.to_thread(db.get_evidence_map, session_id, message_id, user.id)
    if existing and existing.get("status") in ("ready", "no_map"):
        return _map_payload(existing)
    if existing and existing.get("status") == "building" and not evidence_map.is_stale(existing):
        raise _map_refusal(409, "in_progress", "This map is already being built.")
    if evidence_map.attempts_locked(existing):
        raise _map_refusal(409, "too_many_attempts", _TOO_MANY_ATTEMPTS)

    sources = await asyncio.to_thread(db.get_message_sources, session_id, message_id, user.id)
    if not sources:
        raise _map_refusal(409, "no_sources", "This answer has no saved sources to map.")
    writer = get_admin_client()
    if writer is None:
        raise HTTPException(status_code=503, detail=_MAPS_UNAVAILABLE)

    slot_key = f"map:{user.id}"
    if not await _map_slots.try_acquire(user.id):
        audit.record("inflight_rejected", user_id=user.id)
        raise HTTPException(status_code=429, detail=_MAP_BUSY)
    research_held = False
    try:
        research_held = await _research_slots.try_acquire(slot_key)
        if not research_held:
            audit.record("inflight_rejected", user_id=user.id)
            raise HTTPException(status_code=429, detail=_TOO_MANY_IN_FLIGHT)
        claim = await asyncio.to_thread(
            db.claim_evidence_map, session_id, message_id, user.id,
            evidence_map.MODEL, evidence_map.stale_before(),
            datetime.now(timezone.utc) - evidence_map.ATTEMPT_WINDOW, writer
        )
        if not claim:
            raise _map_refusal(409, "in_progress", "This map is already being built.")
        token = claim["token"]

        async def finish(status: str, built: Optional[Dict[str, Any]], code: Optional[str]) -> bool:
            return await asyncio.to_thread(
                db.finish_evidence_map, session_id, message_id, user.id, status, built, code, token, writer
            )

        async def release() -> None:
            await asyncio.to_thread(
                db.release_evidence_map, session_id, message_id, user.id, token, claim["row"], writer
            )

        try:
            reservation = await spend_guard.charge(_spend_store, user.id, "research", evidence_map.COST_USD)
        except HTTPException:
            await release()
            raise

        partial_retry_used = bool(((claim["row"] or {}).get("map") or {}).get("pages_partial"))

        async def fail(code: str) -> None:
            await spend_guard.refund(_spend_store, reservation)
            marker = {"pages_partial": True} if partial_retry_used or code == "pages_partial" else None
            await finish("failed", marker, code)

        async def on_stage(stage: str) -> None:
            try:
                await asyncio.wait_for(asyncio.to_thread(
                    db.set_evidence_map_stage, session_id, message_id, user.id, stage, token, writer
                ), timeout=_STAGE_WRITE_TIMEOUT)
            except asyncio.TimeoutError:
                logger.warning(f"Saving the map stage for {message_id[:8]} timed out")

        try:
            built = await evidence_map.build_with_timeout(question, answer.get("content", ""), sources, on_stage=on_stage)
            verdict = await moderation.check(evidence_map.moderation_text(built), "output", user.id)
            if verdict.flagged:
                raise evidence_map.MapBuildError("moderation")
        except evidence_map.MapBuildError as e:
            if e.code == "too_few_steps":
                unread = any(not p.get("page_read") for p in (e.partial or {}).get("sources", []))
                if unread and not partial_retry_used:
                    await fail("pages_partial")
                    raise HTTPException(status_code=502, detail=_MAP_FAILED)
                await spend_guard.refund(_spend_store, reservation)
                await finish("no_map", None, e.code)
                return _map_payload({"status": "no_map", "error": e.code})
            logger.warning(f"Evidence map for {message_id[:8]} failed: {e.code}")
            await fail(e.code)
            raise HTTPException(status_code=502, detail=_MAP_FAILED)
        except asyncio.CancelledError:
            await spend_guard.refund(_spend_store, reservation)
            await release()
            raise
        except Exception as e:
            logger.error(f"Evidence map for {message_id[:8]} crashed: {type(e).__name__}")
            observability.capture(e)
            await fail("error")
            raise HTTPException(status_code=502, detail=_MAP_FAILED)

        if await finish("ready", built, None):
            return {"status": "ready", "map": evidence_map.public_map(built), "error": None}
        row = await asyncio.to_thread(db.get_evidence_map, session_id, message_id, user.id)
        if row and row.get("status") == "ready" and row.get("map"):
            if evidence_map.started_at(row) != evidence_map.started_at({"started_at": token}):
                await spend_guard.refund(_spend_store, reservation)
            return _map_payload(row)
        logger.error(f"Evidence map for {message_id[:8]} built but not saved; refunded")
        await spend_guard.refund(_spend_store, reservation)
        return {"status": "ready", "map": evidence_map.public_map(built), "error": None}
    finally:
        if research_held:
            _research_slots.release(slot_key)
        _map_slots.release(user.id)


@app.delete("/api/history/{session_id}")
async def delete_session(
    session_id: str,
    http: Request,
    user: AuthedUser = Depends(write_user)
):
    """Delete one of the caller's sessions and its messages."""
    try:
        logger.info(f"🗑️ Deleting session: {session_id[:8]}")

        db = _db_for(user)
        if not db or not db.is_connected:
            raise HTTPException(status_code=503, detail="Database not connected")

        success = await asyncio.to_thread(db.delete_session, session_id, user.id)

        # False covers both "no such session" and "not yours".
        if not success:
            raise HTTPException(status_code=404, detail="Session not found")
        
        logger.info(f"Session deleted successfully")
        product_events.record("chat_deleted", user_id=user.id, gpc=_gpc(http))

        # After the delete, so a ratings failure can't keep a chat the user removed.
        # What's left holds no text, and goes with the account.
        admin_client = get_admin_client()
        if admin_client is not None:
            try:
                await asyncio.to_thread(feedback.delete_for_session, admin_client, user.id, session_id)
            except Exception as e:
                logger.warning(f"Ratings not deleted with their chat: {type(e).__name__}")
                observability.capture(e)

        return {
            "success": True,
            "message": "Session deleted",
            "session_id": session_id
        }
        
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Delete failed: {e}")
        observability.capture(e)
        raise HTTPException(status_code=500, detail="Failed to delete session")

if __name__ == "__main__":
    import uvicorn
    logger.info("="*60)
    logger.info("VETTAN AI BACKEND v5.0.0 STARTING")
    logger.info("="*60)
    port = int(os.environ.get("PORT", 8000))
    uvicorn.run(app, host="0.0.0.0", port=port, log_level="info")