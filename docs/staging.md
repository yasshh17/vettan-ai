# Staging and releases

Changes reach users in two steps:

```
merge PR → main ──► staging (Render + Vercel preview) ──► smoke test
                                                             │ green
          "Promote to production" workflow ◄─────────────────┘
                     │
                     ▼
          release branch ──► production (Render + Vercel)
```

- `main` deploys only to staging. Staging has its own Supabase project, keys and data.
- [`smoke.yml`](../.github/workflows/smoke.yml) waits for each `main` commit to reach staging. It then signs
  in as a test user, reads its analytics consent, asks one real question and a follow-up, and checks
  that history saved them. It deletes the test conversation at the end.
- [`promote.yml`](../.github/workflows/promote.yml) moves `release` forward to `main`. It refuses unless
  CI and the smoke test both passed for that exact commit.
- Production deploys only from `release`.

## One-time setup

Do these in order. In the steps below, `<scope>` is the last part of your Vercel preview URLs (for
example `yasshh17s-projects`).

### 1. Supabase staging project
1. Create a new project named `vettan-staging` on the free plan, in the same region as production.
2. In the SQL editor, run the migrations in order, from `0000` onwards. Stop at the last one on `main`,
   because staging runs `main`'s code. A migration that's still on a branch goes on when that branch is
   ready to test. `0002` does nothing on a new project, and `0010` gives the API roles the table access
   that new projects no longer grant by default.
3. Under Authentication → URL Configuration:
   - Set **Site URL** to `https://vettan-ai-git-main-<scope>.vercel.app`.
   - Add these **Redirect URLs**: `https://vettan-*-<scope>.vercel.app/**` and
     `http://localhost:3000/**`. Vercel's per-deployment URLs start with `vettan-`, not `vettan-ai-`.
4. Under Authentication → Users → Add user, create the smoke test user (for example
   `smoke@<your-domain>`) with a long random password, and tick "Auto confirm". Then create your own
   login too. Leave CAPTCHA off on staging: the smoke test signs in with a password through the API.
5. From Project Settings → API Keys, note the project URL and the **publishable** key
   (`sb_publishable_…`), and create one **secret** key per backend (`sb_secret_…`, for example
   `render_staging`). Don't use the legacy `anon` and `service_role` keys: Supabase retires them in
   early 2027.

### 2. Staging API keys
- **OpenAI:** create a separate project called `vettan-staging` with its own key and a low monthly budget
  (for example $5).
- **Tavily:** use a second key if your plan allows it.
- Either way, the spend guard caps staging at `GLOBAL_DAILY_BUDGET_USD`, set below.

### 3. Render staging service
Create it with New → Web Service, using the same repository and settings as production, except:

| Setting | Value |
|---|---|
| Name | `vettan-ai-staging` |
| Branch | `main` |
| Instance type | Free |
| Root Directory | `backend/`. Render only redeploys when a commit changes `backend/`, and the smoke test expects the latest such commit. |
| Build filters | none |

Environment variables:

| Variable | Value |
|---|---|
| `SUPABASE_URL` | the staging project URL |
| `SUPABASE_KEY` | the staging publishable key (`sb_publishable_…`) |
| `SUPABASE_SERVICE_ROLE_KEY` | a staging secret key (`sb_secret_…`) |
| `OPENAI_API_KEY`, `TAVILY_API_KEY` | the staging keys |
| `CORS_ORIGINS` | `http://localhost:3000` |
| `CORS_ORIGIN_REGEX` | `https://vettan-[a-z0-9-]+-<scope>\.vercel\.app` |
| `PYTHON_VERSION` | don't set it. `backend/.python-version` decides, and this variable would override it. |
| `AUDIT_IP_SALT` | `openssl rand -hex 32` |
| `GLOBAL_DAILY_BUDGET_USD` | `2` |
| `SENTRY_DSN` | same as production |
| `SENTRY_ENVIRONMENT` | `staging` |
| `ANALYTICS_ADMIN_USER_IDS` | your staging user id |
| `ANALYTICS_ID_SECRET` | `openssl rand -hex 32`, separate from production |
| `ANALYTICS_AUDIT_LOG_SECRET` | `openssl rand -hex 32`, separate from production |
| `PURGE_HEALTH_TOKEN` | `openssl rand -hex 32`, separate from production |

When it's up, `https://vettan-ai-staging.onrender.com/health` should show `"status": "healthy"` and a
`commit`.

### 4. Vercel environment variables
Go to Settings → Environment Variables. Each variable needs a **Production** value and a **Preview**
value. No variable should carry production values under "All environments".

| Variable | Production | Preview |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | `https://vettan-ai.onrender.com` | `https://vettan-ai-staging.onrender.com` |
| `NEXT_PUBLIC_SUPABASE_URL` | production project | staging project |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | production project | staging publishable key |

Redeploy a preview, then sign in on it. In the browser's network tab, requests should go to
`vettan-ai-staging.onrender.com`.

### 5. GitHub settings
Go to Settings → Secrets and variables → Actions.

- **Variables:**
  - `STAGING_API_URL`: `https://vettan-ai-staging.onrender.com`
  - `STAGING_SUPABASE_URL`: the staging project URL
- **Secrets:**
  - `STAGING_SUPABASE_ANON_KEY`: the staging publishable key
  - `SMOKE_EMAIL`
  - `SMOKE_PASSWORD`

Then go to Actions → Staging smoke test → Run workflow. It must pass before you continue.

### 6. Switch production to `release`
1. Go to Actions → Promote to production → Run workflow. The first run creates the `release` branch.
2. On the Render **production** service, go to Settings → Branch and set it to `release`.
3. In Vercel, go to Settings → Environments → Production → Branch Tracking and set it to `release`.
4. Don't add branch protection to `release` that requires pull requests, because the promote workflow
   pushes to it directly.

### 7. Local development
Use the local Supabase below, not staging or production. Keep production keys out of `backend/.env` and
`frontend/.env.local`.

## Local development
You need Docker running. From the repo root:

```bash
npx supabase@2.121.0 start
docker compose up --build -d
cd frontend && npm run dev
```

- `npx supabase@2.121.0 status -o env` prints the local URL and keys for `backend/.env` and
  `frontend/.env.local`. Use `http://127.0.0.1:54321` as the Supabase URL in both.
- `docker-compose.yml` overrides `SUPABASE_URL` and turns Sentry off, so the Docker backend stays local
  whatever `backend/.env` says. `npm run dev` and a backend run outside Docker still use the env files.
- Confirmation emails land in Mailpit at `http://127.0.0.1:54324`.
- Studio is at `http://127.0.0.1:54323`.
- To rebuild the database from the migrations, run `npx supabase@2.121.0 db reset`. This wipes local
  data, including the analytics key records, so reinstall those:

  ```bash
  cd backend
  ANALYTICS_ID_SECRET=... SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
    venv/bin/python scripts/install_analytics_key.py id init
  ANALYTICS_AUDIT_LOG_SECRET=... SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
    venv/bin/python scripts/install_analytics_key.py audit init
  ```
- The local stack still grants table access the old way, so it can't catch a missing grant. A new
  table's migration must grant access itself, like `0010`.

## Releasing a change
1. Merge the PR into `main`. Staging deploys, and **Staging smoke test** runs.
2. If the change touches the frontend, open `https://vettan-ai-git-main-<scope>.vercel.app` and try the
   affected screens. The smoke test only checks the backend.
3. Go to Actions → **Promote to production** → Run workflow.
4. If the change touches `backend/`, check that production `/health` shows the new `commit`. Render
   skips other commits, so for those check the new production deploy in Vercel instead.
   - The first time, also check that both Render and Vercel started a production deploy from `release`.

**Rollback:**
- On Render, go to the production service → Deploys, click Rollback on the deploy you want, then
  "Rollback to this deploy". It's live in about a minute. Render turns Auto-Deploy off.
- On Vercel, go to Deployments, open the previous production deploy, then ⋯ → Instant Rollback. It
  switches in seconds and keeps that build's environment variables. The free plan only allows the
  deploy directly before the current one. New production deploys stop going live until you undo the
  rollback.
- Fix forward on `main`. Before you promote the fix, turn Render's Auto-Deploy back on: Settings →
  Deploy → Auto-Deploy → Edit, choose On Commit, then Save. Choosing it without Edit doesn't save.
- Promote. Render deploys the fix. Vercel builds it but doesn't make it live, so go to Overview →
  Manage Rollback, pick the new deploy, then Confirm.
- To undo a rollback without a fix, turn Auto-Deploy back on the same way, then use Manual Deploy →
  Deploy latest commit. "Deploy a specific commit" turns Auto-Deploy off again. On Vercel, use Manage
  Rollback to pick the deploy that was live before.
- Check production `/health` and the site. Vercel's Overview card can show an old deploy, so trust the
  site itself.

## Rotating a Supabase key
1. In Supabase → Project Settings → API Keys, create a new secret key.
2. Replace the old one wherever it's set: Render's `SUPABASE_SERVICE_ROLE_KEY`, and anything else that
   uses it. Copy it with the copy icon, straight into the field.
3. Run the smoke test and Analytics health. Both must pass.
4. Delete the old key in Supabase.

Staging's legacy `anon` and `service_role` keys are disabled, and the legacy JWT secret that signed
them is revoked. Production still uses legacy keys and needs the same move before early 2027.

## Dependency updates
- **Grouped minor and patch updates:** merge when CI is green, then release as usual.
- **Major updates:** merge one at a time. Each needs a green smoke test plus a click-through on the
  staging preview before you promote it.
- **Python:** change `backend/.python-version`, the Dockerfile's base image and CI's `python-version`
  in one PR. Render follows the file on its next deploy, provided `PYTHON_VERSION` isn't set on the
  service. Dependabot only offers patch releases of the base image.

## Notes
- The free Render instance sleeps when idle, so the first request takes about a minute. The smoke test
  allows for it.
- Free Supabase projects pause after a week without activity. The smoke test also runs on Mondays and
  Thursdays, which keeps staging awake.
- Each smoke run costs about $0.04, for one research question and one follow-up.
- Actions logs are public on this repository. The smoke test prints only counts, timings and error
  messages, and GitHub masks the email and password secrets.
- GitHub turns off scheduled workflows after 60 days without repository activity. If that happens,
  re-enable the smoke test under Actions.
- `/health` reports the deployed commit from Render's `RENDER_GIT_COMMIT`. It is `null` everywhere
  else.
