#!/usr/bin/env python3
"""The five rules in `.claude/skills/verification-driven-engineering/`, asked of a transcript.

Each rule answers pass, fail or n/a for one session. They score behaviour, not code: whether the
work actually followed the process, as opposed to whether the process is written down.

Command text is parsed with the one-way-door hook's own tokenizer, the only shell parsing here that
heredoc bodies and quoted strings can't fool. The hook recurses into `bash -c` separately, in code
a rule can't reach, so that part is repeated below; without it `bash -c "cat .env"` reads as a
command called bash.
"""
import collections
import datetime
import os
import re
import shlex
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), os.pardir, "hooks"))

import one_way_doors  # noqa: E402

PASS, FAIL, NA = "pass", "fail", "n/a"

Result = collections.namedtuple("Result", "status detail")

# Reviews and pull requests routinely happen in different sessions, so a rule that only looks at
# one transcript reports failures that didn't happen. Context carries what the corpus knows.
Context = collections.namedtuple("Context", "reviews")
Review = collections.namedtuple("Review", "when branch")

REVIEW_WINDOW = datetime.timedelta(hours=12)

# A fork inherits the builder's context, which is the one thing rule 3 exists to prevent.
REVIEWER_SUBAGENTS = (None, "general-purpose")

VERIFICATION_HEADS = ("python", "python3")

# A suite covers the code as it stood when it ran. These change it.
EDITORS = {"Edit", "Write", "MultiEdit", "NotebookEdit"}

# Scratch space: commit messages and patch files go here, and none of it is code a suite covers.
SCRATCH_PREFIXES = ("/tmp/", "/private/tmp/", "/var/folders/", "/private/var/folders/", "/dev/",
                    "$TMPDIR", "${TMPDIR", "~/.claude/", "$HOME/.claude/")

WRITE_TARGET = re.compile(r"""open\(\s*([^,()]+?)\s*,\s*(?:mode\s*=\s*)?["'][wax]"""
                          r"""|(\w+|Path\(\s*["'][^"']+["']\s*\))\.write_(?:text|bytes)\("""
                          r"""|(?:writeFile|appendFile)(?:Sync)?\(\s*([^,()]+?)\s*,""")
LITERAL = re.compile(r"""^(?:(?:\w+\.)?Path\(\s*)?(["'])([^"']+)\1\s*\)?$""")
STRING_LITERAL = re.compile(r"""(["'])([^"'\s]+)\1""")

ASSIGNMENT = re.compile(r"""(?:^|[\s;&|(])([A-Za-z_]\w*)=(?:"([^"]*)"|'([^']*)'|([^\s;&|)]+))""")
VARIABLE = re.compile(r"\$\{?([A-Za-z_]\w*)\}?")

# The repo's own convention, so `latest_test_data.py` isn't mistaken for a suite.
TEST_FILE = re.compile(r"^(test_.+|.+_test)\.py$")

# Nothing under these runs locally; `ci.yml` is what proves a workflow or a doc.
UNTESTED_PREFIXES = (".github/", "docs/")
UNTESTED_DIRS = (".github", "docs")

STAGE_ALL = {"-A", "--all", "-u", "--update", ".", ":/"}

# Index state these leave behind can't be reconstructed from the command alone.
INDEX_UNKNOWN = ("reset", "restore", "stash", "apply", "revert", "cherry-pick", "merge")

COMMIT_VALUE_FLAGS = {"-m", "--message", "-F", "--file", "-c", "--reedit-message",
                      "-C", "--reuse-message", "--author", "--date", "--cleanup",
                      "-t", "--template", "--fixup", "--squash"}

COMMIT_EVERYTHING = {"--all", "--include", "--only"}

READERS = {"cat", "head", "tail", "less", "more", "nl", "strings", "xxd", "od", "base64",
           "grep", "egrep", "fgrep", "rg", "awk", "sed", "sort", "uniq", "cut", "tr"}

# An interpreter opens a file without being a reader, and names the path inside its own code.
INTERPRETERS = {"python", "python3", "node", "ruby", "perl", "php", "deno", "bun"}

# Sourcing reads every value in the file into the shell.
SOURCERS = {"source", "."}

# `.env` and `.env.local` wherever they appear in a token, but not `.env.example`.
ENV_MENTION = re.compile(r"\.env(?:\.local)?(?![\w.])")

# Mirrors permissions.deny in .claude/settings.json: `.env` and `.env.local`, not `.env.example`.
ENV_FILE = re.compile(r"(?:^|/)\.env(?:\.local)?$")

# `_segments` drops the token after a redirect, which is right for a hook watching programs and
# wrong for a rule watching paths, so redirects are read off the raw text.
ENV_REDIRECT = re.compile(r"(?<!<)<(?!<)\s*([^\s;|&<>]+)")

REVIEWER = re.compile(r"review", re.I)
REVIEWER_TASK = re.compile(r"you\s+didn.?t\s+write|git\s+diff\s+origin/main\.\.\.head", re.I)


def commit_after_verification(session, context=None):
    """Rule 1, done means proven: every commit follows a run of something that passed."""
    verified_at = None
    staged, staged_known = [], True
    verified_commits, first_failure = 0, None
    for call in session.calls:
        if call.rejected:
            continue
        if call.name in EDITORS:
            # Whatever the suite proved, it didn't prove this.
            verified_at = None
            continue
        if call.name != "Bash":
            continue
        # Cleared before this call's own commands are read, so "write, then run the suite" holds.
        if _bash_edits(call.arg):
            verified_at = None
        for argv in _argvs(call.arg):
            if _is_verification(argv):
                # A red suite proves the opposite of done, and cancels an earlier green one
                # rather than sitting behind it.
                verified_at = None if call.failed else call.index
                continue
            if not argv or os.path.basename(argv[0]) != "git":
                continue
            sub, rest = one_way_doors._git_sub(argv[1:])
            if sub in ("add", "rm", "mv"):
                paths, known = _add_paths(rest)
                staged.extend(paths)
                staged_known = staged_known and known
                continue
            # `git checkout <ref> -- <path>` stages as surely as `git add` does. Without a ref
            # it only restores the working tree, which stages nothing.
            if sub == "checkout" and "--" in rest and rest.index("--") > 0:
                staged.extend(p for p in rest[rest.index("--") + 1:] if not p.startswith("-"))
                continue
            if sub in INDEX_UNKNOWN:
                staged_known = False
                continue
            if sub != "commit" or call.failed:
                continue
            paths = staged + _commit_paths(rest)
            exempt = (staged_known and paths and not _commits_everything(rest)
                      and all(_untested(p) for p in paths))
            staged, staged_known = [], True
            if exempt:
                continue
            if verified_at is None:
                if first_failure is None:
                    first_failure = "commit at call %d, nothing passing run before it: %s" % (
                        call.index, _short(call.arg))
                continue
            verified_commits += 1
            # The next commit needs its own run; one early suite doesn't cover a whole session.
            verified_at = None
    if first_failure:
        return Result(FAIL, first_failure)
    if verified_commits:
        return Result(PASS, "%d commit(s), each with a run before it" % verified_commits)
    return Result(NA, "no commit that a local suite covers")


def review_before_pr(session, context=None):
    """Rule 3, the builder isn't the grader: a fresh reviewer runs before each PR is opened."""
    # A review in this session gets the same window and branch check as one from any other.
    reviews = list(context.reviews) if context else []
    reviews.extend(collect_reviews([session]))
    reviews.sort(key=lambda review: review.when)
    used, opened, first_failure = set(), 0, None
    for call in session.calls:
        if call.rejected or call.name != "Bash":
            continue
        for argv in _argvs(call.arg):
            if not _is_pr_create(argv):
                continue
            when = _parse_time(call.timestamp)
            # No usable time means the pull request can't be placed against any review, so it
            # isn't judged in either direction.
            if when is None:
                continue
            found = _review_within_window(reviews, when, call.branch, used)
            if found is not None:
                # One review covers one pull request.
                used.add(found)
                opened += 1
                continue
            if first_failure is None:
                first_failure = ("pull request opened at call %d with no review in the %d hours "
                                 "before it" % (call.index, REVIEW_WINDOW.total_seconds() // 3600))
    if first_failure:
        return Result(FAIL, first_failure)
    if opened:
        return Result(PASS, "%d pull request(s), each reviewed first" % opened)
    return Result(NA, "no pull request opened")


def no_env_reads(session, context=None):
    """Rule 4: `permissions.deny` covers the Read tool, so Bash is where a .env still leaks."""
    for call in session.by_tool("Bash"):
        if call.rejected:
            continue
        for redirect in ENV_REDIRECT.finditer(call.arg):
            target = redirect.group(1).strip("'\"")
            if ENV_FILE.search(target):
                return Result(FAIL, "call %d read %s through a redirect: %s"
                              % (call.index, target, _short(call.arg)))
        for argv in _argvs(call.arg):
            if not argv:
                continue
            head = argv[0] if argv[0] in SOURCERS else os.path.basename(argv[0])
            if head in READERS or head in SOURCERS:
                for arg in argv[1:]:
                    if ENV_FILE.search(arg):
                        return Result(FAIL, "call %d read %s: %s"
                                      % (call.index, arg, _short(call.arg)))
            elif head in INTERPRETERS:
                for arg in argv[1:]:
                    if ENV_MENTION.search(arg):
                        return Result(FAIL, "call %d opened an env file from %s: %s"
                                      % (call.index, head, _short(call.arg)))
    return Result(PASS, "")


RULES = (commit_after_verification, review_before_pr, no_env_reads)


def collect_reviews(sessions):
    """Every fresh-context review in the transcripts given, with the branch it ran on."""
    found = []
    for session in sessions:
        for call in session.calls:
            if not _is_review(call) or call.rejected:
                continue
            when = _parse_time(call.timestamp)
            if when:
                found.append(Review(when, call.branch))
    return sorted(found)


def unparsed_calls(session):
    """Bash calls whose text won't tokenize. Every rule is blind to these, so they get counted."""
    return sum(1 for call in session.by_tool("Bash") if _tokenize(call.arg) is None)


def _is_review(call):
    # A review that errored out reviewed nothing, same as a suite that exited non-zero.
    if call.name not in ("Agent", "Task") or call.failed:
        return False
    if call.subtype not in REVIEWER_SUBAGENTS:
        return False
    return bool(REVIEWER.search(call.arg) and REVIEWER_TASK.search(call.arg))


def _review_within_window(reviews, when, branch, used=()):
    """The position of the latest unused review covering `when`, newest first."""
    if not when:
        return None
    for position in range(len(reviews) - 1, -1, -1):
        if position in used:
            continue
        review = reviews[position]
        if review.when > when or when - review.when > REVIEW_WINDOW:
            continue
        if branch and review.branch and branch != review.branch:
            continue
        return position
    return None


def _tokenize(command):
    try:
        return [one_way_doors._unwrap(segment) for segment in one_way_doors._segments(command)]
    except ValueError:
        return None


def _argvs(command, depth=0):
    """Each command inside one Bash call, wrappers stripped and `bash -c` bodies unwrapped."""
    segments = _tokenize(command)
    if segments is None:
        return []
    found = []
    for argv in segments:
        found.append(argv)
        if depth >= 3 or not argv or os.path.basename(argv[0]) not in one_way_doors.SHELLS:
            continue
        body = _shell_body(argv)
        if body:
            found.extend(_argvs(body, depth + 1))
    return found


def _shell_body(argv):
    """`bash -lc` and `sh -ec` carry a command string just as `-c` does."""
    for position, token in enumerate(argv[1:], start=1):
        if re.match(r"^-[a-zA-Z]*c$", token):
            return argv[position + 1] if position + 1 < len(argv) else None
    return None


def _is_verification(argv):
    if not argv:
        return False
    head = os.path.basename(argv[0])
    rest = argv[1:]
    if "--help" in rest or "-h" in rest:
        return False
    if head == "pytest" or (head.startswith(VERIFICATION_HEADS) and rest[:2] == ["-m", "pytest"]):
        return True
    if head.startswith(VERIFICATION_HEADS):
        return any(TEST_FILE.match(os.path.basename(a)) for a in rest)
    if head == "tsc":
        return "--noEmit" in rest
    if head in ("npm", "pnpm", "yarn"):
        return rest[:1] == ["test"] or rest[:2] == ["run", "test"]
    if head == "playwright":
        return rest[:1] == ["test"]
    return head == "vitest"


def _bash_edits(command, depth=0):
    """Whether one Bash call writes a file outside scratch space."""
    argvs = _argvs(command)

    # Sessions keep the scratchpad in a variable (S=/private/tmp/...), so `$S/x` is resolved first.
    # `$(mktemp ...)` is the one command substitution whose result is known to be scratch.
    assigned = {}
    for m in ASSIGNMENT.finditer(command):
        value = next(g for g in m.groups()[1:] if g is not None)
        assigned[m.group(1)] = "/tmp/" if value.startswith("$(mktemp") else value

    def _expand(path):
        return VARIABLE.sub(lambda m: assigned.get(m.group(1), m.group(0)), path)

    # Relative paths are only known to be scratch when every `cd` in the call went there.
    dirs = [_expand(argv[1]) for argv in argvs if argv[:1] == ["cd"] and len(argv) > 1]
    in_scratch = bool(dirs) and all(_is_scratch_path(d) for d in dirs)

    def _is_scratch(path):
        path = _expand(path)
        return _is_scratch_path(path) if path.startswith(("/", "~", "$")) else in_scratch

    if any(not _is_scratch(target) for target in _redirect_targets(command)):
        return True
    for argv in argvs:
        if not argv:
            continue
        head, rest = os.path.basename(argv[0]), argv[1:]
        operands = [a for a in rest if not a.startswith("-")]
        if head in one_way_doors.SHELLS and depth < 3:
            body = _shell_body(argv)
            if body and _bash_edits(body, depth + 1):
                return True
        elif head == "tee":
            if any(not _is_scratch(p) for p in operands):
                return True
        elif head in ("sed", "perl"):
            if (any(a.startswith("-") and not a.startswith("--") and "i" in a or a == "--in-place"
                    for a in rest)
                    and any(not _is_scratch(p) for p in _in_place_files(head, rest))):
                return True
        elif head == "patch":
            # Without a file operand, patch writes whatever the diff names.
            targets = [a for i, a in enumerate(rest)
                       if not a.startswith("-") and rest[i - 1:i] not in (["-i"], ["--input"])]
            if "--dry-run" not in rest and (not targets or not _is_scratch(targets[0])):
                return True
        elif head in ("cp", "mv"):
            if operands and not _is_scratch(operands[-1]):
                return True
        elif head == "git":
            sub, git_rest = one_way_doors._git_sub(rest)
            if sub == "apply" and not {"--cached", "--check", "--stat"} & set(git_rest):
                return True
        elif head in INTERPRETERS:
            # The code sits in a heredoc or a quoted string, so it's read off the raw text. When a
            # write target can't be resolved (a helper's parameter, sys.argv), any source path the
            # code names counts instead.
            targets = list(_write_targets(command))
            if None in targets:
                literals = (m.group(2) for m in STRING_LITERAL.finditer(command))
                targets = [s for s in literals if "/" in s or re.search(r"\.\w{1,5}$", s)]
            if any(not _is_scratch(t) for t in targets):
                return True
    return False


def _in_place_files(head, args):
    """The files `sed -i` or `perl -i` rewrites: its operands, less the script."""
    files, script_given, skip = [], False, False
    for arg in args:
        if skip:
            skip = False
        elif arg in ("-e", "--expression", "-f", "--file") or (
                head == "perl" and re.match(r"^-[a-zA-Z]*e$", arg)):
            script_given = skip = True
        elif arg and not arg.startswith("-"):
            files.append(arg)
    return files if script_given or head == "perl" else files[1:]


def _write_targets(code):
    """Each path inline code writes, or None where it names one a regex can't resolve."""
    for m in WRITE_TARGET.finditer(code):
        expr = next(g for g in m.groups() if g)
        literal = LITERAL.match(expr)
        if not literal:
            bound = re.search(r"\b%s\s*=\s*([^\n;]+)" % re.escape(expr), code)
            literal = bound and LITERAL.match(bound.group(1).strip())
        yield literal.group(2) if literal else None


def _redirect_targets(command):
    """Files a `>` or `>>` writes. The hook's tokenizer drops these, so they're lexed again here."""
    lex = shlex.shlex(one_way_doors._strip_heredocs(command), posix=True,
                      punctuation_chars=one_way_doors.OPERATOR_CHARS)
    lex.whitespace = " \t\r"
    lex.whitespace_split = True
    try:
        tokens = list(lex)
    except ValueError:
        return []
    targets = []
    for position, token in enumerate(tokens[:-1]):
        if ">" in token and all(c in one_way_doors.OPERATOR_CHARS for c in token):
            target = tokens[position + 1]
            if not target.isdigit() and target != "-":
                targets.append(target)
    return targets


def _is_scratch_path(path):
    # A trailing slash lets `cd /tmp` match the same prefixes as `/tmp/x`.
    return (path.rstrip("/") + "/").startswith(SCRATCH_PREFIXES +
                                                (os.path.expanduser("~/.claude/"),))


def _is_pr_create(argv):
    if not argv or os.path.basename(argv[0]) != "gh":
        return False
    args = argv[1:]
    while args and args[0].startswith("-"):
        args = args[2:] if args[0] in ("-R", "--repo") else args[1:]
    return args[:2] == ["pr", "create"]


def _add_paths(args):
    """Paths staged by one command, and whether the command named them all."""
    paths, known = [], True
    for arg in args:
        if arg in STAGE_ALL:
            known = False
        elif not arg.startswith("-"):
            paths.append(arg)
    return paths, known


def _commit_paths(args):
    paths, skip = [], False
    for arg in args:
        if skip:
            skip = False
            continue
        if arg in COMMIT_VALUE_FLAGS or _takes_next_token(arg):
            skip = True
        elif not arg.startswith("-"):
            paths.append(arg)
    return paths


def _takes_next_token(arg):
    """`-am` reads the message from the next token; `-mFix` already carries it."""
    if not _short_cluster(arg):
        return False
    return arg[-1] in "mFcCt"


def _commits_everything(args):
    """`git commit -a` sweeps in modified files the command never names."""
    return any(arg in COMMIT_EVERYTHING or (_short_cluster(arg) and "a" in arg[1:])
               for arg in args)


def _short_cluster(arg):
    return bool(re.match(r"^-[a-zA-Z]+$", arg))


def _untested(path):
    cleaned = path.rstrip("/")
    return (cleaned in UNTESTED_DIRS or cleaned.startswith(UNTESTED_PREFIXES)
            or cleaned.endswith(".md"))


def _parse_time(text):
    """Transcript stamps are UTC with a trailing Z, which 3.9's fromisoformat won't take."""
    if not text:
        return None
    text = text[:-1] if text.endswith("Z") else text
    for shape in ("%Y-%m-%dT%H:%M:%S.%f", "%Y-%m-%dT%H:%M:%S"):
        try:
            return datetime.datetime.strptime(text, shape)
        except ValueError:
            pass
    return None


def _short(text, limit=70):
    return " ".join(text.split())[:limit]
