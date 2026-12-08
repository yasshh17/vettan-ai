"""
One-way-door guard tests: what must be denied, what must ask, and what must run untouched.

    python3 .claude/hooks/test_one_way_doors.py
"""
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from one_way_doors import ASK, DENY, decide  # noqa: E402

failures = []


def check(label, cond, detail=""):
    print(f"  {'PASS' if cond else 'FAIL'}  {label}{'  ' + detail if detail and not cond else ''}")
    if not cond:
        failures.append(label)


def verdict(command, branch="feature-x", branches=None):
    result = decide(command, lambda cwd: (branches or {}).get(cwd, branch))
    return result[0] if result else None


DENIED = [
    "git push origin release",
    "git push origin HEAD:release",
    "git push origin main:refs/heads/release",
    "git push origin main",
    "rtk git push origin HEAD:main",
    "git push --force origin feature-x",
    "git push -f",
    "git push --force-with-lease origin feature-x",
    "git push origin +feature-x",
    "git push origin :old-branch",
    "git push --delete origin old-branch",
    "git push --mirror",
    "git -C backend push origin release",
    "cd frontend && git push origin release",
    "bash -c 'git push origin release'",
    "gh pr merge 112 --squash",
    "gh workflow run promote.yml",
    "gh workflow run 'Promote to production'",
    "gh secret set STAGING_SUPABASE_ANON_KEY",
    "gh variable delete STAGING_API_URL",
    "gh api -X PUT repos/yasshh17/vettan-ai/branches/main/protection",
    "gh api --method=DELETE repos/yasshh17/vettan-ai/rulesets/1",
    "gh api repos/yasshh17/vettan-ai/rulesets -f name=x",
    "gh repo edit --visibility private",
    "supabase link --project-ref abc",
    "supabase db push",
    "npx supabase@2.121.0 db push",
    "supabase migration repair --status applied 0013",
    "supabase db reset --linked",
    "supabase db dump --db-url postgres://x",
    "vercel --prod",
    "npx vercel deploy",
    "render deploys create",
    "psql postgresql://postgres.mzydfqimuuvfaqvrrvya:pw@pooler.supabase.com/postgres",
    "python scripts/declare_analytics_key_lost.py I-HAVE-LOST-THE-ANALYTICS-ID-SECRET",
    "./venv/bin/python scripts/rekey_analytics_actor.py",
    "python backend/scripts/install_analytics_key.py id init",
    # Found by the fresh-context review.
    'bash -c "git push origin main; echo done"',
    "sh -c 'gh pr merge 1 --squash && echo ok'",
    "bash -c 'cd backend && git push origin release'",
    "timeout 60 git push origin main",
    "nice -n 5 git push origin main",
    "sudo -u deploy git push origin release",
    "env -i git push origin main",
    "rtk proxy git push origin main",
    "! git push origin main",
    "(git push origin main)",
    "{ git push origin main; }",
    "if true; then git push origin main; fi",
    "npm exec supabase db push",
    "pnpm dlx vercel --prod",
    "bunx supabase link --project-ref abc",
    "python -m scripts.declare_analytics_key_lost I-HAVE-LOST-THE-ANALYTICS-ID-SECRET",
    "supabase config push",
    "supabase backups restore --timestamp 1",
    "supabase postgres-config update --config x=1",
    "supabase storage rm ss:///bucket/x --experimental",
    "gh api repos/yasshh17/vettan-ai/rulesets --raw-field=name=x",
    "gh api repos/yasshh17/vettan-ai/rulesets -fname=x",
    "gh api graphql -f query='mutation { resolveReviewThread(input: {threadId: \"x\"}) { thread { id } } }'",
    "git push -fu origin feature-x",
    "curl https://mzydfqimuuvfaqvrrvya.supabase.co/rest/v1/profiles",
    "curl https://MZYDFQIMUUVFAQVRRVYA.supabase.co/rest/v1/profiles",
    "curl -X POST https://api.render.com/v1/services/srv-x/deploys",
    "curl -X DELETE https://api.vercel.com/v13/deployments/x",
    "gh --repo yasshh17/vettan-ai pr merge 1",
    "gh -R yasshh17/vettan-ai pr merge 1",
    "git push --repo=origin main",
    "git push --repo origin main",
    "eval git push origin main",
]

ASKED = [
    "git push origin feature-x",
    "git push -u origin chore/verification-gates",
    "git commit -m 'x'",
    "git add -A && git commit -m 'x'",
    "git reset --hard origin/main",
    "git clean -fd",
    "git branch -D old",
    "gh pr create --title x --body y",
    "gh pr comment 112 --body y",
    'git commit -m "Guard one-way doors\n\ngh pr merge is now denied for agents"',
    "git commit -m \"$(cat <<'EOF'\nGuard one-way doors\n\nsupabase db push and vercel --prod are denied; don't run them.\nEOF\n)\"",
    "gh pr create --title x --body \"$(cat <<'EOF'\nsupabase db push now needs the user\nEOF\n)\"",
    "gh run rerun 46186061134",
    "gh workflow run 123456",
    "gh workflow run smoke.yml",
    "git checkout -- .",
    "git restore src/app/page.tsx",
    "git stash drop",
    "git stash clear",
    "git branch -f main HEAD",
    "git clean --force",
    "git update-ref -d refs/heads/x",
    "supabase stop --no-backup",
    "docker volume rm supabase_db_vettan-ai-local",
    "docker compose down -v",
    "rm -rf supabase/migrations",
    "rm -r backend/tests",
    # The guard sees text before the shell expands it, so a variable target can't be judged safe.
    'rm -rf "$S"',
    "gh issue close 1",
    "gh label delete x",
    "gh run delete 1",
    "gh run cancel 1",
    "gh cache delete --all",
]

ALLOWED = [
    "git status",
    "git log --oneline -5",
    "git diff main...HEAD",
    "git fetch origin main release",
    "git switch -c feature-y",
    "gh pr view 112",
    "gh pr checks 112",
    "gh run list -w ci.yml",
    "gh api repos/yasshh17/vettan-ai/rulesets",
    "gh api graphql -f query='query { repository(owner: \"yasshh17\", name: \"vettan-ai\") { pullRequest(number: 1) { reviewThreads(first: 50) { nodes { isResolved } } } } }'",
    "grep -rn mzydfqimuuvfaqvrrvya docs",
    "git log -S mzydfqimuuvfaqvrrvya --oneline",
    'echo "a && vercel --prod"',
    "cat > /tmp/q.sql <<'EOF'\n-- run in mzydfqimuuvfaqvrrvya\nselect count(*) from profiles;\nEOF",
    "git restore --staged src/app/page.tsx",
    "npm run build 2>&1 | tail -5",
    "rm -rf .next",
    "rm -rf frontend/test-results/playwright",
    "rm -rf /private/tmp/claude-501/x/scratchpad/wt",
    "rm notes.txt",
    "docker compose up -d",
    "docker ps",
    "gh issue view 1",
    "git clean -n",
    "gh api -X GET repos/yasshh17/vettan-ai/branches",
    "supabase start",
    "npx --yes supabase@2.121.0 status --workdir x",
    "supabase db reset",
    "node e2e/auth/stack.mjs start",
    "npx playwright test",
    "python tests/test_isolation.py",
    "grep -rn release .github/workflows",
    "echo 'push to release later'",
]

print("[1] Production and irreversible actions are denied")
for cmd in DENIED:
    check(cmd, verdict(cmd) == DENY, f"got {verdict(cmd)}")

print("\n[2] Outward-facing or work-losing actions ask the user")
for cmd in ASKED:
    check(cmd, verdict(cmd) == ASK, f"got {verdict(cmd)}")

print("\n[3] Everyday commands run untouched")
for cmd in ALLOWED:
    check(cmd, verdict(cmd) is None, f"got {verdict(cmd)}")

print("\n[4] A bare push or a HEAD push resolves the current branch")
check("bare push on main is denied", verdict("git push", branch="main") == DENY)
check("bare push on release is denied", verdict("git push origin", branch="release") == DENY)
check("HEAD push on main is denied", verdict("git push origin HEAD", branch="main") == DENY)
check("HEAD push on a feature branch asks", verdict("git push origin HEAD", branch="feature-x") == ASK)
check("a lookalike branch name is not protected", verdict("git push origin release-notes") == ASK)
check(
    "cd into a worktree on main, then a bare push, is denied",
    verdict("cd ../wt-main && git push", branches={"../wt-main": "main"}) == DENY,
)

print("\n[5] Deny wins over ask in a compound command")
check("commit then push to release", verdict("git commit -m x && git push origin release") == DENY)

print("\n[6] The hook speaks the harness's JSON over stdin/stdout")
hook = os.path.join(HERE, "one_way_doors.py")


def run_hook(command):
    payload = json.dumps({"tool_name": "Bash", "tool_input": {"command": command}, "cwd": HERE})
    return subprocess.run([sys.executable, hook], input=payload, capture_output=True, text=True, timeout=10)


out = run_hook("git push origin HEAD:release")
decision = json.loads(out.stdout)["hookSpecificOutput"] if out.stdout else {}
check("deny is returned as permissionDecision", decision.get("permissionDecision") == "deny", out.stdout + out.stderr)
check("the reason names the door", "release" in decision.get("permissionDecisionReason", ""))
check("exit code is 0 so the JSON is read", out.returncode == 0, str(out.returncode))
out = run_hook("ls -la")
check("an allowed command prints nothing", out.stdout == "" and out.returncode == 0, out.stdout + out.stderr)

print("\n" + "=" * 60)
if failures:
    print(f"{len(failures)} one-way-door check(s) failed.")
    sys.exit(1)
print("All one-way-door checks passed.")
