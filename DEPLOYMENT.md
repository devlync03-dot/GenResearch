# GenResearch deployment guide

This repository contains three separately deployed services:

| Service | Host | Repository root |
| --- | --- | --- |
| Main Next.js frontend | Vercel | `front-end` |
| Admin Next.js app | Vercel | `admin` |
| FastAPI backend | Render | `backend` |

Both Vercel projects use the same GitHub repository and `main` branch, but each has its own Vercel project and root directory. The backend is a Docker service on Render.

## Before deploying

1. Deploy only the intended, reviewed changes after they have been committed and pushed to the configured branch. Local edits and untracked files are not included in Vercel or Render deployments.
2. Review the current verification results below. They are a local snapshot, not evidence that production services or credentials are configured correctly. Re-run checks after changing code or dependencies.
3. Create or choose the Supabase project that this new application should use. Do not reuse credentials from the prior project unless that is intentional.
4. Arrange an Ollama service reachable from Render. Install `nomic-embed-text` for embeddings and the configured chat/agent model if Ollama generation fallback is enabled.
5. Confirm the configured Modal endpoint is active and that you have valid Modal proxy token credentials. Never commit tokens or paste them into source files.

### Local verification snapshot (2026-12-04)

| Check | Result |
| --- | --- |
| Main frontend `npm run build` | Passed, including TypeScript and static generation. |
| Main frontend `npm run lint` | Failed: 17 errors and 6 warnings. Review/fix or explicitly accept these before treating lint as a release gate. |
| Admin `npm run build` | Passed, including TypeScript and static generation. |
| Admin `npm run lint` | Failed: 6 errors and 17 warnings. Review/fix or explicitly accept these before treating lint as a release gate. |
| Backend Docker image build | Passed with the current `backend/Dockerfile` and requirements. |
| Backend image `/health` smoke test | Passed: returned HTTP 200 and `status: ok`. This does not verify external services. |
| Focused backend chat/retrieval/vector tests | Passed: 17 tests. |
| Full backend suite on the host | Could not collect because the host Python environment is missing/incompatible with backend dependencies. The full suite has not been verified. |
| `docker compose config --quiet` | Passed, with warnings because the root Compose environment did not provide the public Supabase URL/key. Supply the correct values before using Compose. |
| Live Supabase, Render, Vercel, Modal, Ollama, auth, and CORS checks | Not performed. Verify these against the actual deployment before accepting traffic. |

Passing builds do not imply clean lint, passing full backend tests, or working production integrations. Do not describe this project as fully deployment-verified until the failed/unverified checks above have been addressed or explicitly accepted.

## Supabase database and vector setup

Apply the SQL files in `backend/supabase/migrations/` to the chosen Supabase project in timestamp order. In particular:

- `20261008_doc_structure.sql` creates the document-structure schema.
- `20261203_supabase_pgvector.sql` creates the pgvector table, indexes, and current scoped hybrid-search RPC.
- `20261204_upgrade_hybrid_chat_search.sql` upgrades an existing database whose initial pgvector migration predates hybrid search. It is safe to re-run on that older installation; a fresh database that already ran the current `20261203` migration does not need this extra upgrade.

The pgvector migration uses HNSW iterative scans and requires pgvector 0.8.0 or newer. Keep the Supabase service-role key only in the backend.

Existing embeddings in a local Chroma database are not transferred automatically. Previous pipeline-session vectors are not migrated either. After applying the pgvector migration, re-index existing papers from their accessible PDF files with `cd backend && python -m scripts.reindex_papers`. This creates vectors in Supabase using the configured Ollama embedding model; verify the PDFs are available to the backend before starting a full re-index.

## Deploy the backend to Render

1. In Render, create a **Web Service** and connect the GitHub repository containing GenResearch.
2. Configure the service:
   - **Branch:** `main`
   - **Root Directory:** `backend`
   - **Runtime:** Docker
   - **Dockerfile Path:** `./Dockerfile` (relative to the root directory)
   - **Health Check Path:** `/health`
3. Choose an instance appropriate for the app. Document processing and concurrent agent requests need memory and CPU; a sleeping/free instance is not suitable for persistent application use.
4. Add a persistent disk. Mount it at `/app/storage` to preserve uploaded PDFs and generated files across restarts. Vector data is stored in Supabase, so it does not require a backend disk mount.
5. Add the required environment variables in Render's service settings. Use the values from `backend/env.recommended` as a reference, but keep secrets only in Render's secret environment settings:

   **Required for application data and generation**

   | Variable | Value |
   | --- | --- |
   | `SUPABASE_URL` | URL of the Supabase project used by this deployment |
   | `SUPABASE_SERVICE_KEY` | Supabase service-role/secret key; backend only, never expose to Vercel |
   | `MODAL_PROXY_TOKEN_ID` | Modal proxy token ID |
   | `MODAL_PROXY_TOKEN_SECRET` | Modal proxy token secret |
   | `MODAL_BASE_URL` | Active OpenAI-compatible Modal endpoint URL, including `/v1` |
   | `MODAL_MODEL` | Model available at that endpoint; default is `deepseek-ai/DeepSeek-V4.1-Flash-1017` |
   | `OLLAMA_BASE_URL` | Reachable Ollama base URL, without `/api/embed` |
   | `OLLAMA_EMBED_MODEL` | Installed embedding model; default is `nomic-embed-text` |
   | `OLLAMA_CHAT_MODEL` | Installed Ollama chat model used when generation falls back from Modal |
   | `OLLAMA_AGENT_MODEL` | Installed Ollama agent model used when generation falls back from Modal |
   | `CORS_ORIGINS` | Comma-separated production origins for both Vercel apps; see below |

   **Recommended runtime settings**

   Copy the non-secret defaults from `backend/env.recommended` into Render as needed, including `DEBUG=False`, `OLLAMA_REQUEST_TIMEOUT=600`, `OLLAMA_KEEP_ALIVE=30m`, `OLLAMA_EMBED_PREFIXES=true`, and the `MODAL_*` generation settings. Review the recommended file for retrieval, chunking, and scraping options. The backend uses Modal as its primary generator and the configured Ollama chat/agent models as generation fallbacks; Ollama also provides embeddings. Do not upload `.env` files to GitHub.

6. Deploy the service and copy its public HTTPS URL, for example `https://genresearch-api.onrender.com`.
7. Check `https://<render-service-host>/health`. It should return an `ok` status. Then check `/health/ready`; it reports the Modal and Ollama provider readiness. A failing readiness check means generation or embeddings are not ready even if `/health` is healthy.

### Connecting Render to a Tailscale Ollama host

Render does not join your personal Tailscale network automatically. Setting `OLLAMA_BASE_URL` to `localhost` or a Tailscale `100.x` address is not sufficient unless the Render workload has an authenticated route to that tailnet host. Configure and verify a supported Tailscale connection or subnet-router path for the Render service, restrict access to the Ollama host, and do not expose an unauthenticated Ollama port publicly. From the deployed backend, verify `/health/ready` and an embedding-dependent request before indexing or serving users.

### CORS origins

Set `CORS_ORIGINS` to the exact HTTPS origins of the production Vercel deployments, separated by commas and with no trailing slash. For example:

```text
https://genresearch.vercel.app,https://genresearch-admin.vercel.app
```

Replace those example hosts with the actual Vercel domains. If you add custom domains, add those origins too. Preview deployments have different hostnames; add a preview origin explicitly when needed and redeploy/restart the backend. Do not use `*` for an authenticated deployment.

## Deploy the main frontend to Vercel

1. In Vercel, import the same GitHub repository as a new project.
2. Set **Root Directory** to `front-end`. Leave the framework preset as Next.js and use the detected `npm run build` build command and `npm run start` output behavior.
3. In the Vercel project's **Settings → Environment Variables**, set the following for Production (and Preview/Development only if those environments should connect to this backend and Supabase project):

   | Variable | Value |
   | --- | --- |
   | `NEXT_PUBLIC_SUPABASE_URL` | URL of the selected Supabase project |
   | `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase publishable/anon key for that project |
   | `NEXT_PUBLIC_API_URL` | Render backend HTTPS URL, e.g. `https://genresearch-api.onrender.com` |

   These `NEXT_PUBLIC_*` values are exposed to browser code and are embedded during the Vercel build. Never put a Supabase service-role key or Modal token here. Redeploy after changing them.
4. Deploy and open the production URL. Test registration/login, paper listing, and one backend feature to verify both Supabase and Render connectivity.

## Deploy the admin app to Vercel

1. Create a second Vercel project from the same GitHub repository.
2. Set **Root Directory** to `admin`; keep the Next.js preset and detected build command.
3. Set these environment variables for the admin project's relevant environments:

   | Variable | Value |
   | --- | --- |
   | `NEXT_PUBLIC_SUPABASE_URL` | The same Supabase project URL as the main frontend |
   | `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | The same Supabase publishable/anon key |

4. Deploy it, then add its production domain to the backend's `CORS_ORIGINS` and restart/redeploy the Render service if not already included.
5. Verify the admin app can sign in and load only the data its Supabase policies permit. Do not place the Supabase service-role key in the admin app. Admin authorization must be enforced by trusted server/database policies, not merely by hiding UI.

## Supabase Auth URL configuration

In the selected Supabase project, open **Authentication → URL Configuration**:

1. Set **Site URL** to the main frontend's production URL.
2. Add the main frontend and admin production URLs to **Redirect URLs**.
3. Add explicit Vercel preview URLs if you intend to test authentication on previews. Do not allow arbitrary redirect destinations.

Use the project-specific Supabase URL/key in both Vercel projects and the matching project URL/service key in Render.

## Post-deployment verification

- Both Vercel projects complete a production build and serve their home pages.
- Backend `/health` returns successfully and `/health/ready` reports available providers.
- Browser developer tools show no CORS, Supabase URL/key, or API URL errors.
- Login/register and password-reset flows redirect to an allowed Supabase URL.
- Main frontend backend actions reach the Render HTTPS URL.
- Ask a question in Chat with Documents about an indexed PDF and verify the generated response includes relevant sources when available.
- Upload a test PDF, restart the Render service, and verify that vector data remains available in Supabase and the PDF remains available on the persistent disk.
- Test an embedding-dependent action and a generation action separately.
- Check Render logs and Vercel deployment logs. Never include secret values in shared logs or support requests.

## Updating deployments

Commits pushed to `main` trigger deployments for both Vercel projects and the Render service, if automatic deploys are enabled. Vercel environment variable changes require a new deployment. Render environment changes restart/redeploy the service. Back up persistent data before storage or database migrations.
