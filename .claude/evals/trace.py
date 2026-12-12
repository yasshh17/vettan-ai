#!/usr/bin/env python3
"""Read a Claude Code session transcript into the few events the rules ask about.

Sessions reach 12 MB, so files are streamed and only what a rule needs is kept. Two joins matter.
A tool call's permission decision and its error flag arrive later, on the record carrying that
call's result, matched on tool_use_id — a call and its outcome are never on the same line. And work
a session delegates lands in `<session-id>/subagents/*.jsonl`, so a suite run or a `.env` read by a
subagent is invisible unless those are merged back in.
"""
import glob
import json
import os
import re
import time

PROJECTS = os.path.expanduser("~/.claude/projects")

# Only these tools carry an argument a rule reads. A Write call's input holds a whole file, so
# leaving it out keeps a long session small in memory.
ARG_FIELD = {"Bash": "command", "Agent": "prompt", "Task": "prompt"}

# Bash text is parsed, so a cut mid-quote turns a valid command into an unparseable one. The limit
# is high enough that it takes a file-sized heredoc to reach, and score.py counts what it loses.
# Prompts are only pattern-matched, so they can be cut freely.
ARG_LIMIT = {"Bash": 100000}
DEFAULT_ARG_LIMIT = 8000


class ToolCall(object):
    __slots__ = ("index", "name", "arg", "subtype", "id", "timestamp", "branch",
                 "decision", "failed")

    def __init__(self, name, arg, subtype, call_id, timestamp, branch):
        self.index = -1
        self.name = name
        self.arg = arg
        self.subtype = subtype
        self.id = call_id
        self.timestamp = timestamp
        self.branch = branch
        self.decision = None
        self.failed = False

    @property
    def rejected(self):
        """A refused command never ran, whoever refused it, so no rule should score it."""
        decision = self.decision if isinstance(self.decision, dict) else {}
        return decision.get("decision") == "reject"

    def __repr__(self):
        return "ToolCall(%d, %s, %r)" % (self.index, self.name, self.arg[:60])


class Session(object):
    def __init__(self, session_id, path, calls, mtime):
        self.id = session_id
        self.path = path
        self.calls = calls
        self.mtime = mtime

    def by_tool(self, *names):
        return [c for c in self.calls if c.name in names]

    def __repr__(self):
        return "Session(%s, %d calls)" % (self.id, len(self.calls))


def read_session(path, include_subagents=True):
    calls = _read_calls(path)
    if include_subagents:
        for delegated in sorted(glob.glob(os.path.join(path[:-len(".jsonl")],
                                                       "subagents", "*.jsonl"))):
            calls.extend(_read_calls(delegated))
        # Stamps are a fixed-width UTC format, so they sort as text.
        calls.sort(key=lambda call: call.timestamp or "")
    for position, call in enumerate(calls):
        call.index = position
    return Session(os.path.basename(path)[:-len(".jsonl")], path, calls, os.path.getmtime(path))


def project_dir(repo_path):
    return os.path.join(PROJECTS, re.sub(r"[^A-Za-z0-9]", "-", os.path.abspath(repo_path)))


def find_sessions(directory, since_days=None):
    paths = sorted(glob.glob(os.path.join(directory, "*.jsonl")))
    if since_days is not None:
        cutoff = time.time() - since_days * 86400
        paths = [p for p in paths if os.path.getmtime(p) >= cutoff]
    return paths


def _read_calls(path):
    calls, outcomes = [], {}
    for line in _lines(path):
        try:
            record = json.loads(line)
        except ValueError:
            continue
        content = (record.get("message") or {}).get("content")
        if not isinstance(content, list):
            continue
        for block in content:
            if not isinstance(block, dict):
                continue
            if block.get("type") == "tool_use":
                calls.append(_tool_call(block, record))
            elif block.get("type") == "tool_result":
                outcomes[block.get("tool_use_id")] = (record.get("permissionDecision"),
                                                      bool(block.get("is_error")))
    for call in calls:
        decision, failed = outcomes.get(call.id, (None, False))
        call.decision = decision
        call.failed = failed
    return calls


def _tool_call(block, record):
    name = block.get("name") or ""
    source = block.get("input") or {}
    field = ARG_FIELD.get(name)
    arg = str(source.get(field, "")) if field else ""
    return ToolCall(name, arg[:ARG_LIMIT.get(name, DEFAULT_ARG_LIMIT)],
                    source.get("subagent_type"), block.get("id"),
                    record.get("timestamp"), record.get("gitBranch"))


def _lines(path):
    # Transcripts are UTF-8. Without saying so, a C-locale machine decodes them as ASCII.
    handle = open(path, "r", encoding="utf-8", errors="replace")
    try:
        for line in handle:
            yield line
    finally:
        handle.close()
