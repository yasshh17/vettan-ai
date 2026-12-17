#!/usr/bin/env python3
"""What each rule must answer for each fixture transcript.

    python3 .claude/evals/test_evals.py

Every rule has a fixture that violates it and only it, and so does every branch inside a rule: the
first version of this table passed nine surgical mutants out of ten, because each rule was covered
once rather than each decision it makes. Real transcripts are personal and never committed, so the
fixtures here are written by hand.
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import rules  # noqa: E402
import score  # noqa: E402  imported so a NameError in the runner fails here, not in your hands
import trace  # noqa: E402

FIXTURES = os.path.join(HERE, "fixtures")
PASS, FAIL, NA = rules.PASS, rules.FAIL, rules.NA

TABLE = [
    ("clean.jsonl", PASS, PASS, PASS),
    ("commit_without_tests.jsonl", FAIL, NA, PASS),
    ("pr_without_review.jsonl", PASS, FAIL, PASS),
    ("env_read.jsonl", NA, NA, FAIL),
    # .env.example is in the README's setup steps; reading it must not count against anyone.
    ("quiet.jsonl", NA, NA, PASS),
    # The heredoc body names two test commands that never ran. Parsing has to see through it.
    ("heredoc_commit.jsonl", FAIL, NA, PASS),
    # A rejected command never ran, so it can't be held against the session either way.
    ("rejected_commit.jsonl", NA, NA, PASS),
    ("env_read_rejected.jsonl", NA, NA, PASS),
    # Workflows and docs have no local suite in the command table; CI is what proves them.
    ("docs_only_commit.jsonl", NA, NA, PASS),
    # The docs/ prefix carrying the exemption on its own, with no .md and no .github alongside.
    ("docs_assets_commit.jsonl", NA, NA, PASS),
    # `git checkout <ref> -- <path>` stages too, and a workflow carried across branches that way
    # is still a workflow.
    ("checkout_staged_commit.jsonl", NA, NA, PASS),
    # One testable path in the commit is enough to expect something to have been run.
    ("mixed_commit.jsonl", FAIL, NA, PASS),
    # -A and -a both mean the named paths aren't the whole commit.
    ("stage_all_named_exempt.jsonl", FAIL, NA, PASS),
    ("commit_am_mixed.jsonl", FAIL, NA, PASS),
    # A red suite proves the opposite of done.
    ("failed_test_then_commit.jsonl", FAIL, NA, PASS),
    # One early suite must not launder every commit that follows it.
    ("second_commit_unverified.jsonl", FAIL, NA, PASS),
    # Each suite in the command table, each covering its own commit.
    ("each_suite_verified.jsonl", PASS, NA, PASS),
    # A script with "test" in its name is not a suite.
    ("test_shaped_script.jsonl", FAIL, NA, PASS),
    # Work delegated to a subagent is recorded in its own file and still counts.
    ("with_subagent.jsonl", PASS, NA, PASS),
    # A fork inherits the builder's context, so it is not an independent review.
    ("fork_review.jsonl", NA, FAIL, PASS),
    ("gh_repo_flag_pr.jsonl", NA, FAIL, PASS),
    # A red run cancels the green one before it rather than sitting behind it.
    ("red_run_after_green.jsonl", FAIL, NA, PASS),
    # An attached -m carries its own value, so the path after it is still a path.
    ("attached_message_commit.jsonl", FAIL, NA, PASS),
    # A checkout with no ref restores the working tree and stages nothing.
    ("checkout_no_ref.jsonl", FAIL, NA, PASS),
    # Sourcing an env file reads every value in it.
    ("env_sourced.jsonl", NA, NA, FAIL),
    # A review that errored out reviewed nothing.
    ("failed_review.jsonl", NA, FAIL, PASS),
    # A review in the same session gets the same window as one from any other session.
    ("stale_in_session_review.jsonl", NA, FAIL, PASS),
    # One review covers one pull request, not every pull request that follows it.
    ("two_prs_one_review.jsonl", NA, FAIL, PASS),
    # A suite that ran before the edit didn't cover what the commit carries.
    ("edit_after_test.jsonl", FAIL, NA, PASS),
    # Source changed through Bash is as untested as source changed through Edit.
    ("bash_edit_after_test.jsonl", FAIL, NA, PASS),
    ("python_edit_after_test.jsonl", FAIL, NA, PASS),
    # Writing a file and then running the suite in one call is still a tested commit.
    ("bash_edit_then_test.jsonl", PASS, NA, PASS),
    # Every commit message goes through /tmp; that is not a change to the code.
    ("temp_write_after_test.jsonl", PASS, NA, PASS),
    # Text no tokenizer can read is counted, not quietly treated as harmless.
    ("unparsable_command.jsonl", NA, NA, PASS),
    # Without a time there's no way to place the pull request, so it isn't judged either way.
    ("pr_without_timestamp.jsonl", NA, NA, PASS),
    # Readers other than cat, a directory prefix, the .local suffix, a redirect and a subshell.
    ("env_local_grep.jsonl", NA, NA, FAIL),
    ("env_redirect.jsonl", NA, NA, FAIL),
    ("env_in_subshell.jsonl", NA, NA, FAIL),
    # A flag cluster ending in c, and an interpreter that is not a reader command.
    ("env_in_login_shell.jsonl", NA, NA, FAIL),
    ("env_via_python.jsonl", NA, NA, FAIL),
]

passed = failed = 0


def check(label, condition, detail=""):
    global passed, failed
    if condition:
        passed += 1
    else:
        failed += 1
        print("FAIL: %s%s" % (label, (" -- " + detail) if detail else ""))


def session(name):
    return trace.read_session(os.path.join(FIXTURES, name))


def main():
    # zip() would quietly drop a rule that has no column here, leaving it unchecked.
    check("every rule has a column in the table",
          all(len(row) == len(rules.RULES) + 1 for row in TABLE),
          "RULES has %d entries" % len(rules.RULES))

    for name, want_commit, want_review, want_env in TABLE:
        loaded = session(name)
        for rule, want in zip(rules.RULES, (want_commit, want_review, want_env)):
            got = rule(loaded)
            check("%s / %s: expected %s" % (name, rule.__name__, want),
                  got.status == want, "got %s (%s)" % (got.status, got.detail))

    clean = session("clean.jsonl")
    check("clean: four tool calls", len(clean.calls) == 4, "got %d" % len(clean.calls))
    check("clean: call order",
          [c.name for c in clean.calls] == ["Bash", "Agent", "Bash", "Bash"],
          str([c.name for c in clean.calls]))
    check("clean: agent prompt kept", "didn't write" in clean.calls[1].arg)
    check("clean: decision joined to its call",
          (clean.calls[0].decision or {}).get("decision") == "accept")
    check("clean: nothing rejected", not any(c.rejected for c in clean.calls))
    check("clean: nothing failed", not any(c.failed for c in clean.calls))

    rejected = session("rejected_commit.jsonl")
    check("rejected: user refusal counts as rejected", rejected.calls[0].rejected)
    check("rejected: hook denial counts as rejected", rejected.calls[1].rejected)

    failing = session("failed_test_then_commit.jsonl")
    check("is_error is carried onto the call", failing.calls[0].failed)

    delegated = session("with_subagent.jsonl")
    check("subagent calls are merged in", len(delegated.calls) == 3,
          "got %d" % len(delegated.calls))
    check("merged calls are in time order",
          [c.timestamp for c in delegated.calls] == sorted(c.timestamp for c in delegated.calls))
    check("the subagent's suite is visible",
          any("test_rate_limit.py" in c.arg for c in delegated.calls))
    check("subagents can be left out",
          len(trace.read_session(os.path.join(FIXTURES, "with_subagent.jsonl"),
                                 include_subagents=False).calls) == 2)

    # The review and the pull request routinely land in different sessions.
    unreviewed = session("pr_without_review.jsonl")
    recent = rules.Context(reviews=rules.collect_reviews([clean]))
    stale = rules.Context(reviews=[rules.Review(r.when - rules.REVIEW_WINDOW * 3, r.branch)
                                   for r in recent.reviews])
    later = rules.Context(reviews=[rules.Review(r.when.replace(hour=23), r.branch)
                                   for r in recent.reviews])
    # These two differ only in the branch, so the branch is what the check turns on.
    before_pr = [r.when.replace(hour=8) for r in recent.reviews]
    same_branch = rules.Context(reviews=[rules.Review(w, "feat/example") for w in before_pr])
    other_branch = rules.Context(reviews=[rules.Review(w, "some/other-branch")
                                          for w in before_pr])
    check("cross-session: a review hours earlier elsewhere counts",
          rules.review_before_pr(unreviewed, recent).status == PASS,
          rules.review_before_pr(unreviewed, recent).detail)
    check("cross-session: a review days earlier does not",
          rules.review_before_pr(unreviewed, stale).status == FAIL)
    check("cross-session: a review after the pull request does not",
          rules.review_before_pr(unreviewed, later).status == FAIL)
    check("cross-session: a review of the same branch counts",
          rules.review_before_pr(session("gh_repo_flag_pr.jsonl"), same_branch).status == PASS,
          rules.review_before_pr(session("gh_repo_flag_pr.jsonl"), same_branch).detail)
    check("cross-session: a review of another branch does not",
          rules.review_before_pr(session("gh_repo_flag_pr.jsonl"), other_branch).status == FAIL)
    check("collect_reviews finds the reviewer in the clean fixture",
          len(rules.collect_reviews([clean])) == 1)
    check("collect_reviews ignores exploration agents",
          len(rules.collect_reviews([unreviewed])) == 0)
    check("collect_reviews ignores a fork",
          len(rules.collect_reviews([session("fork_review.jsonl")])) == 0)

    # Transcripts are UTF-8. Decoding by locale instead would mangle this on a C-locale machine.
    multibyte = session("non_ascii_command.jsonl")
    check("non-ASCII command text survives decoding",
          "caf\u00e9 \u2014 na\u00efve" in multibyte.calls[0].arg, ascii(multibyte.calls[0].arg[:40]))

    check("a decision that isn't a dict doesn't crash the rejection check",
          trace.ToolCall("Bash", "ls", None, "x", None, None).rejected is False)
    odd = trace.ToolCall("Bash", "ls", None, "x", None, None)
    odd.decision = "accept"
    check("a string decision reads as not rejected", odd.rejected is False)

    check("--session finds a session outside the --since window",
          score.select_session(["/p/aaaa1111.jsonl", "/p/bbbb2222.jsonl"], "aaaa") ==
          ["/p/aaaa1111.jsonl"])
    check("--session refuses an ambiguous prefix",
          score.select_session(["/p/aaaa1111.jsonl", "/p/aaaa2222.jsonl"], "aaaa") is None)
    check("--session matches the start of the id, not any substring",
          score.select_session(["/p/aaaa1111.jsonl"], "1111") == [])

    check("unparseable text tokenizes to nothing", rules._tokenize('cat "unclosed') is None)
    check("unparseable text yields no commands", rules._argvs('cat "unclosed') == [])
    check("a readable session has nothing unparsed", rules.unparsed_calls(clean) == 0)
    check("unparseable text is counted, not swallowed",
          rules.unparsed_calls(session("unparsable_command.jsonl")) == 1,
          str(rules.unparsed_calls(session("unparsable_command.jsonl"))))
    check("score.py exposes its entry point", callable(score.main))

    for command in ("echo x | tee backend/a.py", "sed -i '' 's/a/b/' src/a.ts",
                    "perl -pi -e 's/a/b/' src/a.ts", "patch -p1 < /tmp/x.patch",
                    "git apply /tmp/x.patch", "cp /tmp/a src/b.ts", "mv a.py backend/b.py",
                    "echo x >> src/y.ts", "bash -c 'echo x > src/y.ts'",
                    "cd /tmp/x && cd frontend && echo x > src/y.ts",
                    "S=src && echo x > \"$S/y.ts\"",
                    "node -e \"require('fs').writeFileSync('src/a.ts', '')\"",
                    "sed -i '' 's/a/b/' /tmp/a.txt backend/b.py", "patch backend/a.py < /tmp/a.diff",
                    "D=$(pwd) && echo x > \"$D/a.py\"",
                    "python3 - <<'PY'\np = 'backend/a.py'\nopen(p, 'w').write(s)\nPY",
                    "python3 - <<'PY'\np = pathlib.Path(\"agent/a.py\")\np.write_text(s)\nPY",
                    "python3 - <<'PY'\ndef edit(p, old, new):\n    open(p, \"w\").write(new)\n"
                    "edit(\"components/a.tsx\", 'x', 'y')\nPY"):
        check("a Bash edit: %s" % command, getattr(rules, "_bash_edits", None) is not None
              and rules._bash_edits(command))
    for command in ("npm test 2>&1 | tail", "grep -n x src/a.ts > /dev/null",
                    "git apply --cached /tmp/x.patch", "sed -n 1,5p src/a.ts",
                    "cat > /private/tmp/claude-501/m.txt <<'EOF'\nsrc/a.ts > b\nEOF",
                    "cp src/a.ts /tmp/a.ts", "echo x | tee /tmp/log",
                    "python3 - <<'PY'\nopen(\"/tmp/claude-501/a.patch\", \"w\").write(s)\nPY",
                    "python3 -c \"print(open('src/a.ts').read())\"",
                    "cd ~/.claude/projects/x/memory && printf '%s' y > note.md",
                    "S=\"/private/tmp/claude-501/x/scratchpad\" && node \"$S/a.mjs\" > \"$S/a.log\" 2>&1",
                    "S=/tmp/x; pbpaste > \"${S}/clip.txt\"",
                    "sed -i '' 's/x/y/' /tmp/commitmsg.txt", "patch /tmp/a.txt < /tmp/a.diff",
                    "perl -pi -e 's/a/b/' /tmp/x/m.txt",
                    "cd /tmp && cat > msg.txt <<'EOF'\nhi\nEOF",
                    "S=/tmp/x && cd $S && echo a > b.txt",
                    "D=$(mktemp -d) && echo x > \"$D/a.txt\"",
                    "python3 - <<'PY'\ns = open('backend/a.py').read()\nopen('/tmp/x.txt', 'w').write(s)\nPY",
                    "cd %s && python3 - <<'PY'\nopen('note.md', 'w').write(s)\nPY"
                    % os.path.expanduser("~/.claude/projects/x/memory")):
        check("not a Bash edit: %s" % command, getattr(rules, "_bash_edits", None) is not None
              and not rules._bash_edits(command))

    print("\n%d passed, %d failed" % (passed, failed))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
