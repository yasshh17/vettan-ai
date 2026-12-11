#!/usr/bin/env python3
"""Score real sessions against the behaviour rules.

    python3 .claude/evals/score.py                  the last 30 days
    python3 .claude/evals/score.py --all --json     everything, as data to diff later

Reads local transcripts only, and never writes. It exits 0 even when rules fail: a failure here is
something to go and look at, not a broken build. `test_evals.py` is the part CI gates on.
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import rules  # noqa: E402
import trace  # noqa: E402

REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), os.pardir,
                                    os.pardir))


def select_session(paths, wanted):
    """The one transcript whose id starts with `wanted`. None when the prefix is ambiguous."""
    matches = [p for p in paths if os.path.basename(p).startswith(wanted)]
    return None if len(matches) > 1 else matches


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--since", type=int, default=30, metavar="DAYS")
    parser.add_argument("--all", action="store_true", help="every session, ignoring --since")
    parser.add_argument("--session", help="score one session by id")
    parser.add_argument("--project", default=REPO, help="repo path whose transcripts to read")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    directory = trace.project_dir(args.project)
    if not os.path.isdir(directory):
        parser.error("no transcripts for %s (looked in %s)" % (args.project, directory))

    # A named session is wanted whatever its age, so --since doesn't apply to it.
    paths = trace.find_sessions(directory, None if (args.all or args.session) else args.since)
    if args.session:
        chosen = select_session(paths, args.session)
        if chosen is None:
            parser.error("%s matches more than one session; give more of the id" % args.session)
        if not chosen:
            parser.error("no session whose id starts with %s" % args.session)
        paths = chosen

    # Reviews live in whichever session ran them, so the corpus is read once for those before
    # anything is scored — never only the sessions --since or --session narrowed us to.
    context = rules.Context(reviews=rules.collect_reviews(
        trace.read_session(p) for p in trace.find_sessions(directory)))

    tally = dict((rule.__name__, {"pass": 0, "fail": 0, "n/a": 0}) for rule in rules.RULES)
    failures, unparsed = [], 0
    for path in paths:
        session = trace.read_session(path)
        unparsed += rules.unparsed_calls(session)
        for rule in rules.RULES:
            result = rule(session, context)
            tally[rule.__name__][result.status] += 1
            if result.status == rules.FAIL:
                failures.append({"session": session.id, "rule": rule.__name__,
                                 "detail": result.detail})

    if args.json:
        print(json.dumps({"sessions": len(paths), "tally": tally, "failures": failures,
                          "unparsed_calls": unparsed}, indent=2, sort_keys=True))
        return 0

    print("%d sessions from %s\n" % (len(paths), directory))
    print("%-28s %6s %6s %6s" % ("rule", "pass", "fail", "n/a"))
    for name in sorted(tally):
        counts = tally[name]
        print("%-28s %6d %6d %6d" % (name, counts["pass"], counts["fail"], counts["n/a"]))

    if unparsed:
        print("\n%d command(s) no rule could read: text that won't tokenize." % unparsed)

    if failures:
        print("\nfailures")
        for item in failures:
            print("  %s  %s\n    %s" % (item["session"][:8], item["rule"], item["detail"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
