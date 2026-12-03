# GenResearch deployment guide

This repository contains three separately deployed services:

| Service | Host | Repository root |
| --- | --- | --- |
| Main Next.js frontend | Vercel | `front-end` |
| Admin Next.js app | Vercel | `admin` |
| FastAPI backend | Railway | `backend` |

Both Vercel projects use the same GitHub repository and `main` branch, but each has its own Vercel project and root directory. The backend is a Railway Docker service sourced from the `backend` directory.

## Before deploying

1. Deploy only the intended, reviewed changes after they have been committed and pushed to the configured branch. Local edits and untracked files are not included in Vercel or Railway deployments.
2. Review the current verification results below. They are a local snapshot, not evidence that production services or credentials are configured correctly. Re-run checks after changing code or dependencies.
3. Create or choose the Supabase project that this new application should use. Do not reuse credentials from the prior project unless that is intentional.
4. Arrange an Ollama service reachable from Railway. Install `nomic-embed-text` for embeddings and the configured chat/agent model if Ollama generation fallback is enabled.
5. Confirm the configured Modal endpoint is active and that you have valid Modal proxy token credentials. Never commit tokens or paste them into source files.

### Local verification snapshot (2026-12-04)

| Check | Result |
| --- | --- |
| Main frontend `npm run build` | Passed, including TypeScript and static generation. |
| Main frontend `npm run lint` | Failed: 17 errors and 6 warnings. Review/fix or explicitly accept these before treating lint as a release gate. |
| Admin `npm run build` | Passed, including TypeScript and static generation. |
| Admin `npm run lint` | Failed: 6 errors and 17 warnings. Review/fix or explicitly accept these before treating lint as a release gate. |
| Backend Docker image build | Passed with the current Dockerfile and bundled Tailscale CLI/daemon. |
| Backend image health and CORS smoke test | Passed: `/health` returned HTTP 200 and CORS preflight allowed `https://gen-research-rose.vercel.app`. This does not verify production origins or external services. |
| Focused backend CORS, chat, retrieval, Ollama proxy and vector tests | Passed: 55 tests. |
| Tailscale userspace daemon smoke test | Passed locally as the container's non-root user; no tailnet auth or Ollama route was tested. |
| Full backend suite on the host | Could not collect because the host Python environment is missing/incompatible with backend dependencies. The full suite has not been verified. |
| `docker compose config --quiet` | Passed, with warnings because the root Compose environment did not provide the public Supabase URL/key. Supply the correct values before using Compose. |
| Live Supabase, Railway, Vercel, Modal, Ollama, auth, and CORS checks | Not performed. Verify these against the actual deployment before accepting traffic. |

Passing builds do not imply clean lint, passing full backend tests, or working production integrations. Do not describe this project as fully deployment-verified until the failed/unverified checks above have been addressed or explicitly accepted.

## Supabase database and vector setup

Apply the SQL files in `backend/supabase/migrations/` to the chosen Supabase project in timestamp order. In particular:

- `20261008_doc_structure.sql` creates the document-structure schema.
- `20261203_supabase_pgvector.sql` creates the pgvector table, indexes, and current scoped hybrid-search RPC.
- `20261204_upgrade_hybrid_chat_search.sql` upgrades an existing database whose initial pgvector migration predates hybrid search. It is safe to re-run on that older installation; a fresh database that already ran the current `20261203` migration does not need this extra upgrade.

The pgvector migration uses HNSW iterative scans and requires pgvector 0.8.0 or newer. Keep the Supabase service-role key only in the backend.

Existing embeddings in a local Chroma database are not transferred automatically. Previous pipeline-session vectors are not migrated either. After applying the pgvector migration, re-index existing papers from their accessible PDF files with `cd backend && python -m scripts.reindex_papers`. This creates vectors in Supabase using the configured Ollama embedding model; verify the PDFs are available to the backend before starting a full re-index.

## Deploy the backend to Railway

1. Create a Railway project and add a service from the GitHub repository containing GenResearch.
2. Configure the service to build the backend in this monorepo:
   - **Branch:** `main`
   - **Root Directory:** `/backend`
   - **Builder:** Dockerfile
   - **Dockerfile:** `Dockerfile` in the configured root directory
3. This backend listens on port `8000` (see `backend/Dockerfile`). In Railway service variables set `PORT=8000`, configure the service's public networking target port as `8000`, and set the health check path to `/health`. These must agree with the port the container listens on.
4. Optional: attach a Railway volume mounted at `/app/storage` if uploaded PDFs and generated files must survive container restarts. Supabase stores vectors, but uploaded files remain on backend disk. The Railway Free plan's volume limit is 0.5 GB; monitor capacity. Verify the mounted volume is writable by the non-root container user before relying on file uploads.
5. Add the required environment variables in Railway's service settings. Use `backend/env.recommended` as a reference, but enter secrets only in Railway's variable/secret settings:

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

   **Optional Tailscale connection**

   To reach an Ollama server on your tailnet, add `TS_AUTHKEY` as a Railway secret. Use the restricted ephemeral key described below. Do not set `OLLAMA_HTTP_PROXY` manually; the image configures it when Tailscale starts.

   **Recommended runtime settings**

   Copy the non-secret defaults from `backend/env.recommended` into Railway as needed, including `DEBUG=False`, `OLLAMA_REQUEST_TIMEOUT=600`, `OLLAMA_KEEP_ALIVE=30m`, `OLLAMA_EMBED_PREFIXES=true`, and the `MODAL_*` generation settings. Review the recommended file for retrieval, chunking, and scraping options. The backend uses Modal as its primary generator and the configured Ollama chat/agent models as generation fallbacks; Ollama also provides embeddings. Do not upload `.env` files to GitHub.

6. Generate a Railway public domain and copy its HTTPS URL, for example `https://<your-service>.up.railway.app`.
7. Check `https://<your-service>.up.railway.app/health`. It should return an `ok` status. Then check `/health/ready`; it reports the Modal and Ollama provider readiness. A failing readiness check means generation or embeddings are not ready even if `/health` is healthy.

### Railway Free plan limitations

Railway's current Free plan is listed as $0 with no credit card and $5 of monthly resource usage. Free services sleep after 5–10 minutes without outbound traffic and wake when a request arrives; when the included usage is exhausted, services stop until the next billing cycle. Free-plan services are limited to 1 vCPU and 0.5 GB RAM each, and a Free-plan volume is limited to 0.5 GB. These limits can be restrictive for PDF processing and agent workloads. Verify current limits in Railway's [Free plan documentation](https://docs.railway.com/pricing/free-plan) before deployment.

### Connecting Railway to a Tailscale Ollama host

The backend Docker image includes Tailscale's official CLI and daemon and can start a userspace HTTP proxy inside the same container. Ollama requests alone use this proxy; Supabase, Modal, and other backend requests continue to use their normal network path.

1. On the Ollama Windows machine, install the configured models (`nomic-embed-text` plus the configured chat/agent model if fallback generation is needed). Configure Ollama to listen on the Tailscale interface or `0.0.0.0:11434`, and restrict Windows Firewall access to port `11434` to the tailnet. Do not configure public router port forwarding.
2. Verify from another online device in the same tailnet that `http://100.98.172.57:11434/api/tags` responds. The Windows host must remain powered on and connected to Tailscale.
3. In the Tailscale admin console, create a **reusable, ephemeral, pre-approved auth key** with a restricted tag for this backend. Store the key as Railway service variable `TS_AUTHKEY` (secret). The container uses in-memory Tailscale state and registers as an ephemeral node at startup; it does not persist the auth key or Tailscale state in the app volume.
4. Restrict the tailnet ACL/grants so the backend tag can reach only the Ollama device on TCP port `11434`. Do not grant the Railway node broad tailnet access.
5. In Railway, set:

   ```text
   OLLAMA_BASE_URL=http://100.98.172.57:11434
   TS_HOSTNAME=genresearch-api
   ```

   `TS_HOSTNAME` is optional. When `TS_AUTHKEY` is present, the Docker startup script starts Tailscale in userspace mode, authenticates it, and sets `OLLAMA_HTTP_PROXY=http://127.0.0.1:1055` automatically. Do not set `OLLAMA_HTTP_PROXY` to another value while using this built-in proxy.
6. Deploy/redeploy and inspect Railway logs for startup errors. Never paste the auth key into logs, source control, or chat. `/health` confirms only the API process is responding; `/health/ready` must report Ollama models available, then run an actual embedding-dependent request.

If `TS_AUTHKEY` is absent, the container does not start Tailscale and Ollama requests use a direct connection. A Tailscale `100.x` URL alone is not enough. Railway's free service may sleep and restart, so use an ephemeral key; keep an eye on device churn and Railway's included usage. If the Tailscale proxy fails to authenticate, container startup fails rather than silently sending Ollama requests directly.

### CORS origins

Set `CORS_ORIGINS` to the exact HTTPS origins of the production Vercel deployments, separated by commas and with no trailing slash. For example:

```text
https://gen-research-rose.vercel.app,https://<your-admin-domain>.vercel.app
```

The first origin is the production frontend domain shown in the current Vercel deployment. Replace the admin placeholder with its actual domain if you deploy that app. If you add custom domains, add those origins too. Preview deployments have different hostnames; add a preview origin explicitly when needed and redeploy the backend. Do not use `*` for an authenticated deployment.

## Deploy the main frontend to Vercel

1. In Vercel, import the same GitHub repository as a new project.
2. Set **Root Directory** to `front-end`. Leave the framework preset as Next.js and use the detected `npm run build` build command and `npm run start` output behavior.
3. In the Vercel project's **Settings → Environment Variables**, set the following for Production (and Preview/Development only if those environments should connect to this backend and Supabase project):

   | Variable | Value |
   | --- | --- |
   | `NEXT_PUBLIC_SUPABASE_URL` | URL of the selected Supabase project |
   | `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase publishable/anon key for that project |
   | `NEXT_PUBLIC_API_URL` | Railway backend HTTPS URL, e.g. `https://<your-service>.up.railway.app` |

   These `NEXT_PUBLIC_*` values are exposed to browser code and are embedded during the Vercel build. Never put a Supabase service-role key or Modal token here. Redeploy after changing them.
4. Deploy and open the production URL. Test registration/login, paper listing, and one backend feature to verify both Supabase and Railway connectivity.

## Deploy the admin app to Vercel

1. Create a second Vercel project from the same GitHub repository.
2. Set **Root Directory** to `admin`; keep the Next.js preset and detected build command.
3. Set these environment variables for the admin project's relevant environments:

   | Variable | Value |
   | --- | --- |
   | `NEXT_PUBLIC_SUPABASE_URL` | The same Supabase project URL as the main frontend |
   | `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | The same Supabase publishable/anon key |

4. Deploy it, then add its production domain to the backend's `CORS_ORIGINS` and redeploy the Railway service if not already included.
5. Verify the admin app can sign in and load only the data its Supabase policies permit. Do not place the Supabase service-role key in the admin app. Admin authorization must be enforced by trusted server/database policies, not merely by hiding UI.

## Supabase Auth URL configuration

In the selected Supabase project, open **Authentication → URL Configuration**:

1. Set **Site URL** to the main frontend's production URL.
2. Add the main frontend and admin production URLs to **Redirect URLs**.
3. Add explicit Vercel preview URLs if you intend to test authentication on previews. Do not allow arbitrary redirect destinations.

Use the project-specific Supabase URL/key in both Vercel projects and the matching project URL/service key in Railway.

## Post-deployment verification

- Both Vercel projects complete a production build and serve their home pages.
- Railway backend `/health` returns successfully and `/health/ready` reports available providers.
- Browser developer tools show no CORS, Supabase URL/key, or API URL errors.
- Login/register and password-reset flows redirect to an allowed Supabase URL.
- Main frontend backend actions reach the Railway HTTPS URL.
- Ask a question in Chat with Documents about an indexed PDF and verify the generated response includes relevant sources when available.
- Upload a test PDF, restart the Railway service, and verify that vector data remains available in Supabase and the PDF remains available on the mounted volume (if configured).
- Test an embedding-dependent action and a generation action separately.
- Check Railway logs and Vercel deployment logs. Never include secret values in shared logs or support requests.

## Updating deployments

Commits pushed to `main` can trigger deployments for both Vercel projects and the Railway backend when automatic deployments are enabled. Verify each service's configured branch and deployment settings. Vercel environment variable changes require a new deployment; Railway variable changes trigger a redeployment. Back up persistent data before storage or database migrations.
