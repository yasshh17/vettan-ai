#!/usr/bin/env python3
"""
PreToolUse guard for Bash. Denies actions that reach production or can't be undone, and makes
the harness ask before commits, pushes, PR changes and local actions that lose work.

A seatbelt, not a boundary: it reads the command text, so a script can get around it. The real
limits are GitHub's branch rules and not keeping production credentials on this machine.
Must stay stdlib-only and run on the macOS system python3 (3.9).
"""
import json
import os
import re
import shlex
import subprocess
import sys

PROD_PROJECT_REF = "mzydfqimuuvfaqvrrvya"
PROTECTED_BRANCHES = {"main", "release"}
ONE_WAY_SCRIPTS = {"declare_analytics_key_lost.py", "rekey_analytics_actor.py", "install_analytics_key.py"}
SHELLS = {"bash", "sh", "zsh"}
KEYWORDS = {"!", "{", "}", "if", "then", "else", "elif", "do", "while", "until", "fi", "done",
            "time", "exec", "command", "builtin", "nohup"}
# Wrapper → its options that take a value.
WRAPPERS = {"sudo": {"-u", "-g", "-h", "-p", "-C", "-D", "-U", "-r", "-t"}, "env": {"-u", "-C", "-S"},
            "nice": {"-n"}, "timeout": {"-s", "-k", "--signal", "--kill-after"},
            "xargs": {"-I", "-n", "-L", "-P", "-d", "-E", "-s", "-a"}}
PACKAGE_RUNNERS = {("npx",), ("bunx",), ("pnpx",), ("npm", "exec"), ("pnpm", "dlx"), ("pnpm", "exec"),
                   ("yarn", "dlx"), ("yarn", "exec"), ("bun", "x")}
# Reading or writing text that mentions the production ref is fine; anything that could connect isn't.
TEXT_TOOLS = {"grep", "egrep", "fgrep", "rg", "cat", "echo", "printf", "head", "tail", "sed", "awk", "wc",
              "less", "sort", "uniq", "cut", "tr", "ls", "find", "diff", "git"}
# Everything else supabase does touches a hosted project, or will once one is linked.
LOCAL_SUPABASE = {("start",), ("stop",), ("status",), ("init",), ("help",), ("--help",), ("-h",),
                  ("--version",), ("-v",), ("test",), ("db", "reset"), ("db", "diff"), ("db", "lint"),
                  ("db", "start"), ("migration", "new"), ("functions", "new"), ("functions", "serve")}
HOSTED_APIS = ("api.render.com", "api.vercel.com", "api.supabase.com")
# Recursive deletes inside these are rebuilt or temporary.
DISPOSABLE_DIRS = {".next", "node_modules", "test-results", "playwright-report", "__pycache__",
                   ".pytest_cache", "scratchpad"}
OPERATOR_CHARS = "();<>|&\n"
WATCHED = re.compile(r"\b(git|gh|supabase|vercel|render)\b|" + PROD_PROJECT_REF + "|"
                     + "|".join(re.escape(s[:-3]) for s in ONE_WAY_SCRIPTS))

DENY, ASK = "deny", "ask"


def _strip_heredocs(command):
    """Heredoc bodies are data (SQL, commit text), never commands; drop them before parsing."""
    out, pos = [], 0
    for m in re.finditer(r"(?<!<)<<(?!<)-?[ \t]*(['\"]?)([A-Za-z_]\w*)\1", command):
        if m.start() < pos:
            continue
        line_end = command.find("\n", m.end())
        if line_end == -1:
            break
        end = re.compile(r"^[ \t]*" + re.escape(m.group(2)) + r"[ \t]*$", re.M).search(command, line_end + 1)
        out.append(command[pos:line_end])
        pos = end.end() if end else len(command)
    out.append(command[pos:])
    return "".join(out)


def _segments(command):
    lex = shlex.shlex(_strip_heredocs(command), posix=True, punctuation_chars=OPERATOR_CHARS)
    lex.whitespace = " \t\r"
    lex.whitespace_split = True
    segments, current, skip_next = [], [], False
    for tok in lex:
        if skip_next:
            skip_next = False
            continue
        if tok and all(c in OPERATOR_CHARS for c in tok):
            if "<" in tok or ">" in tok:
                if current and current[-1].isdigit():
                    current.pop()
                skip_next = True
                continue
            segments.append(current)
            current = []
            continue
        current.append(tok)
    segments.append(current)
    return [s for s in segments if s]


def _unwrap(argv):
    while argv:
        head = os.path.basename(argv[0])
        if re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", argv[0]) or argv[0] in KEYWORDS:
            argv = argv[1:]
        elif head in WRAPPERS:
            argv = argv[1:]
            while argv and argv[0].startswith("-"):
                argv = argv[2:] if argv[0] in WRAPPERS[head] else argv[1:]
            if head == "timeout" and argv:
                argv = argv[1:]
        elif head == "rtk":
            argv = argv[2:] if argv[1:2] == ["proxy"] else argv[1:]
        elif (head,) in PACKAGE_RUNNERS or tuple([head] + argv[1:2]) in PACKAGE_RUNNERS:
            argv = argv[1:] if (head,) in PACKAGE_RUNNERS else argv[2:]
            while argv and (argv[0].startswith("-")):
                argv = argv[1:]
            if argv:
                argv = [argv[0].split("@")[0] or argv[0]] + argv[1:]
            return argv
        else:
            return argv
    return argv


def _git_sub(args):
    i = 0
    while i < len(args) and args[i].startswith("-"):
        i += 2 if args[i] in ("-C", "-c", "--git-dir", "--work-tree") else 1
    return (args[i], args[i + 1:]) if i < len(args) else (None, [])


def _push(args, branch):
    positional, skip = [], False
    repo_given = any(a == "--repo" or a.startswith("--repo=") for a in args)
    for a in args:
        if skip:
            skip = False
            continue
        if a in ("-o", "--push-option", "--repo", "--receive-pack", "--exec"):
            skip = True
            continue
        if a.startswith("--repo="):
            continue
        if a.startswith("--"):
            if a in ("--force", "--delete", "--mirror", "--all", "--prune") or a.startswith(
                ("--force-with-lease", "--force-if-includes")
            ):
                return DENY, "git push {} rewrites or deletes remote branches; run it yourself.".format(a)
        elif a.startswith("-"):
            if "f" in a or "d" in a:
                return DENY, "git push {} forces or deletes; run it yourself.".format(a)
        else:
            positional.append(a)
    refspecs = (positional if repo_given else positional[1:]) or [branch()]
    for spec in refspecs:
        if spec.startswith("+"):
            return DENY, "A '+' refspec is a force push; run it yourself."
        if spec.startswith(":"):
            return DENY, "Pushing an empty source deletes the remote branch; run it yourself."
        src, _, dst = spec.partition(":")
        target = dst or src
        if target in ("HEAD", "@"):
            target = branch()
        target = re.sub(r"^refs/heads/", "", target or "")
        if target in PROTECTED_BRANCHES:
            return DENY, "Pushing to {} ships code ({}); only a merged PR or Promote may.".format(
                target, "production" if target == "release" else "staging"
            )
    return ASK, "Pushing is outward-facing; the user approves every push."


def _git(args, branch):
    sub, rest = _git_sub(args)
    if sub == "push":
        return _push(rest, branch)
    if sub == "commit":
        return ASK, "The user approves every commit."
    if sub == "reset" and "--hard" in rest:
        return ASK, "git reset --hard discards uncommitted work."
    if sub == "clean" and any(a == "--force" or (a.startswith("-") and not a.startswith("--") and "f" in a)
                              for a in rest):
        return ASK, "git clean -f deletes untracked files."
    if sub == "branch" and any(a in ("-D", "-d", "--delete", "-f", "--force", "-M") for a in rest):
        return ASK, "This deletes or moves a branch and can lose commits."
    if sub == "checkout" and any(a in ("--", ".", "-f", "--force", "-B") for a in rest):
        return ASK, "This checkout discards local changes or resets a branch."
    if sub == "switch" and any(a in ("-C", "--force-create", "-f", "--force", "--discard-changes") for a in rest):
        return ASK, "This switch resets a branch or discards local changes."
    if sub == "restore" and not (any(a in ("--staged", "-S") for a in rest)
                                 and not any(a in ("--worktree", "-W") for a in rest)):
        return ASK, "git restore discards local changes."
    if sub == "stash" and rest[:1] and rest[0] in ("drop", "clear"):
        return ASK, "Dropping a stash loses that work."
    if sub == "update-ref" and "-d" in rest:
        return ASK, "Deleting a ref can lose commits."
    return None


def _gh_api(args):
    positional = [a for a in args if not a.startswith("-")]
    fields = []
    method = None
    for i, a in enumerate(args):
        nxt = args[i + 1] if i + 1 < len(args) else ""
        if a in ("-X", "--method"):
            method = nxt.upper()
        elif a.startswith("--method="):
            method = a.split("=", 1)[1].upper()
        elif a.startswith("-X") and len(a) > 2:
            method = a[2:].upper()
        elif a in ("-f", "-F", "--field", "--raw-field", "--input"):
            fields.append(nxt)
        elif a.startswith(("--field=", "--raw-field=", "--input=")):
            fields.append(a.split("=", 1)[1])
        elif a[:2] in ("-f", "-F") and len(a) > 2 and not a.startswith("--"):
            fields.append(a[2:])
    if positional[:1] == ["graphql"]:
        if any("mutation" in f.lower() for f in fields):
            return DENY, "GraphQL mutations change GitHub state; the user makes those changes."
        return None
    if method is None and fields:
        method = "POST"
    if method not in (None, "GET"):
        return DENY, "gh api writes change GitHub state (rulesets, settings); the user makes those changes."
    return None


def _gh(args):
    while args and args[0].startswith("-"):
        args = args[2:] if args[0] in ("-R", "--repo") else args[1:]
    sub = args[0] if args else ""
    action = args[1] if len(args) > 1 else ""
    if sub == "pr" and action == "merge":
        return DENY, "Merging is the user's call; ask them to merge."
    if sub == "pr" and action in ("create", "close", "edit", "comment", "review", "ready", "reopen"):
        return ASK, "Changing a PR is outward-facing; the user approves it."
    if sub == "workflow" and action == "run":
        if any("promote" in a.lower() for a in args[2:]):
            return DENY, "Promote deploys production; only the user runs it."
        return ASK, "Dispatching a workflow runs real jobs (the smoke test spends API money)."
    if sub == "workflow" and action in ("enable", "disable"):
        return ASK, "Turning a workflow on or off changes CI for everyone."
    if sub == "run" and action == "rerun":
        return ASK, "A re-run may be a Promote run, which deploys production."
    if (sub, action) in (("run", "delete"), ("run", "cancel"), ("cache", "delete")) or (
        sub in ("issue", "label") and action in ("create", "close", "delete", "edit", "comment", "reopen",
                                                 "transfer", "lock", "pin")
    ):
        return ASK, "This changes shared GitHub state; the user approves it."
    if sub in ("secret", "variable") and action in ("set", "delete", "remove"):
        return DENY, "Repo secrets and variables feed deploys; the user changes them."
    if sub == "repo" and action in ("edit", "delete", "rename", "archive"):
        return DENY, "Repo settings are the user's to change."
    if sub == "release" and action in ("create", "delete", "edit", "upload"):
        return DENY, "GitHub releases are published by the user."
    if sub == "api":
        return _gh_api(args[1:])
    return None


def _supabase(args):
    if any(a in ("--linked", "--db-url", "--project-ref") or a.startswith(("--db-url=", "--project-ref="))
           for a in args):
        return DENY, "This supabase command targets a hosted project; only the local stack is allowed."
    positional = [a for a in args if not a.startswith("-")]
    first = positional[:1] or args[:1]
    if first == ["stop"] and "--no-backup" in args:
        return ASK, "supabase stop --no-backup deletes the local database's data."
    if tuple(first) in LOCAL_SUPABASE or tuple(positional[:2]) in LOCAL_SUPABASE:
        return None
    if positional[:2] == ["gen", "types"] and "--local" in args:
        return None
    return DENY, "supabase {} isn't on the local-only list; the user runs it.".format(" ".join(positional[:2]))


def _docker(args):
    words = [a for a in args if not a.startswith("-")]
    if (words[:1] == ["volume"] and words[1:2] in (["rm"], ["prune"])) or words[:2] == ["system", "prune"]:
        return ASK, "Removing Docker volumes deletes local database data."
    if words[:2] == ["compose", "down"] and any(a in ("-v", "--volumes") for a in args):
        return ASK, "compose down -v deletes local database data."
    return None


def _rm(args):
    flags = [a for a in args if a.startswith("-")]
    if not any(a in ("--recursive",) or (not a.startswith("--") and ("r" in a or "R" in a)) for a in flags):
        return None
    targets = [a for a in args if not a.startswith("-")]
    for t in targets:
        parts = set(os.path.normpath(t).split(os.sep))
        if not (parts & DISPOSABLE_DIRS or t.startswith(("/tmp/", "/private/tmp/"))):
            return ASK, "A recursive delete of {} can't be undone.".format(t)
    return None


def _check(argv, branch_of, cwd, depth):
    argv = _unwrap(argv)
    if not argv:
        return None
    prog = os.path.basename(argv[0])
    args = argv[1:]
    if prog in SHELLS and depth < 3:
        for i, a in enumerate(args):
            if a.startswith("-") and not a.startswith("--") and "c" in a and i + 1 < len(args):
                return decide(args[i + 1], branch_of, cwd, depth + 1)
    if prog == "eval" and depth < 3:
        return decide(" ".join(args), branch_of, cwd, depth + 1)
    if prog not in TEXT_TOOLS:
        lowered = [a.lower() for a in argv]
        if any(PROD_PROJECT_REF in a for a in lowered):
            return DENY, "This reaches the production Supabase project, which is read-only for agents."
        if any(h in a for a in lowered for h in HOSTED_APIS):
            return DENY, "This calls a hosting provider's API (deploys, settings); the user does that."
    if any(os.path.basename(a) in ONE_WAY_SCRIPTS or a.split(".")[-1] + ".py" in ONE_WAY_SCRIPTS for a in argv):
        return DENY, "This analytics runbook script can't be undone; the user runs it."
    if prog == "git":
        return _git(args, lambda: branch_of(cwd))
    if prog == "gh":
        return _gh(args)
    if prog == "supabase":
        return _supabase(args)
    if prog == "docker":
        return _docker(args)
    if prog == "rm":
        return _rm(args)
    if prog in ("vercel", "render"):
        return DENY, "The {} CLI acts on live deployments; the user runs it.".format(prog)
    return None


def decide(command, branch_of, cwd=None, depth=0):
    """(DENY|ASK, reason) or None. branch_of(cwd) gives the checked-out branch; deny beats ask."""
    try:
        segments = _segments(command)
    except ValueError:
        if WATCHED.search(command):
            return ASK, "The guard couldn't parse this command; asking instead."
        return None
    verdict = None
    for argv in segments:
        if argv[0] == "cd" and len(argv) > 1:
            cwd = argv[1] if os.path.isabs(argv[1]) or not cwd else os.path.join(cwd, argv[1])
            continue
        result = _check(argv, branch_of, cwd, depth)
        if result and result[0] == DENY:
            return result
        verdict = verdict or result
    return verdict


def _branch_resolver(base):
    cache = {}

    def resolve(cwd):
        path = os.path.join(base or "", cwd) if cwd else base
        if path not in cache:
            try:
                cache[path] = subprocess.run(
                    ["git", "rev-parse", "--abbrev-ref", "HEAD"], cwd=path or None,
                    capture_output=True, text=True, timeout=5,
                ).stdout.strip()
            except Exception:
                cache[path] = ""
        return cache[path]

    return resolve


def main():
    payload = json.load(sys.stdin)
    command = (payload.get("tool_input") or {}).get("command") or ""
    try:
        result = decide(command, _branch_resolver(payload.get("cwd")))
    except Exception as exc:
        result = ASK, "The one-way-door guard failed ({}); asking instead.".format(type(exc).__name__)
    if result:
        decision, reason = result
        print(json.dumps({
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": decision,
                "permissionDecisionReason": "one-way door: " + reason,
            }
        }))


if __name__ == "__main__":
    main()
