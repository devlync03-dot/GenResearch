# GenResearch Project Audit and Improvement Plan

Audit scope: main frontend, admin frontend, FastAPI backend, Supabase/Chroma
data paths, research agents, tests, and deployment configuration.

This is a repository-level engineering review, not a penetration test. Severity
describes likely impact if the behavior is reachable in the deployed
configuration. Findings should be verified against deployed authentication,
database policies, environment variables, and provider settings before release.

## Executive summary

GenResearch has a broad research workflow: paper upload and indexing,
document-grounded Q&A, general chat, paper summarization, literature review,
citation handling, external scholarly search, and proposal workflows. The
architecture separates a Next.js UI, FastAPI services, Supabase application
data, Chroma vector search, model providers, and scholarly metadata providers.

The most important improvement before production is to make identity and
ownership authorization explicit at the backend boundary. Several request
paths accept caller-supplied user IDs, while the backend owns a Supabase
service-role client; resource IDs such as pipeline session IDs also need
ownership checks. This review also found misleading admin success notifications,
unbounded PDF reads, volatile in-memory workflow state, and gaps in test/lint
automation.

## Prioritized findings

### P0 — Backend identity is supplied by the request rather than derived from a verified principal

**Evidence:** `backend/routers/chat.py` request models accept `user_id`;
`backend/routers/papers.py` accepts upload `user_id`; and
`backend/database/supabase_client.py` constructs a service-role client.

**Impact:** Application-level authorization must not assume a submitted user ID
is the authenticated caller. A privileged backend client increases the
importance of verifying identity and resource ownership before each operation.

**Recommendation:** Add a shared FastAPI authentication dependency that
validates the Supabase access token, derives the user ID from verified claims,
and removes or cross-checks caller-provided identity fields. Apply ownership
checks to papers, tasks, reports, and workflow sessions. Keep Supabase RLS as an
additional layer, not a substitute for backend checks when service-role
credentials are used.

**Verification needed:** Exercise authenticated and unauthenticated requests,
valid and invalid tokens, cross-user paper IDs, and all agent/report routes.
Confirm the deployed frontend sends the expected access token.

### P0 — Session and report endpoints need ownership validation

**Evidence:** `backend/routers/pipeline.py` keeps session state in a process-local
`_sessions` map and accesses sessions by `session_id`. Report routes in
`backend/routers/reports.py` also accept a session ID for downloads.

**Impact:** Resource identifiers should not be treated as authorization. The
same in-memory design also loses active state on process restart and does not
share state across replicas.

**Recommendation:** Verify authenticated user ownership on every stream,
questionnaire, scrape-permission, approval, resume, and report route. Persist
workflow state/checkpoints in a shared durable store with retention/TTL rather
than process memory.

### P0 — Approval rejection must never resume a workflow

**Evidence:** The pipeline approval request includes an `approved` boolean.
The audited route accepted this field without using it to gate the resume path.

**Impact:** A decline should be a terminal or waiting state, not an implicit
approval. The approval signal must be honored exactly.

**Recommendation:** On `approved=false`, record the decision and leave the
graph suspended or terminate with an explicit declined status. Only resume
after a true approval. Add API tests for both branches.

**Status:** Implemented in `backend/routers/pipeline.py`; the approval-resume
regression suite passes (5 tests) in the dependency-complete container.

### P1 — Admin session restoration must re-check the admin role

**Evidence:** The admin app has a role check during login, but its restored
session path can transition to the dashboard without repeating that check
(`admin/app/page.tsx`, `admin/app/components/AdminLogin.tsx`).

**Impact:** The UI may display admin controls to a signed-in non-admin. Hiding
the UI is not a data-access boundary, but a role check is still necessary for
correct behavior and should align with database authorization.

**Recommendation:** Centralize session validation and role lookup for initial
session restoration and auth-state changes. Fail closed, show access denied or
sign out on role lookup failure, and retain server/database RLS checks.

### P1 — Some admin actions show success without executing an operation

**Evidence:** `admin/app/components/SettingsPage.tsx` shows success notifications
for maintenance/security actions that are not wired to backend operations.

**Impact:** Operators may believe sessions were terminated, backups completed,
or a vector store was flushed when no operation occurred.

**Recommendation:** Implement authenticated server-side operations and display
their real status. Until then, disable or label the controls as unavailable;
never return a success-shaped UI message for a no-op.

### P1 — PDF upload reads the complete file into memory without a size limit

**Evidence:** `backend/routers/papers.py` reads uploaded files with
`await file.read()` and validates the filename suffix.

**Impact:** Large or misleading uploads can consume memory and processing
resources. A `.pdf` suffix alone does not establish that the payload is a valid
PDF.

**Recommendation:** Enforce a documented maximum size during streaming,
validate content type and PDF signature, and consider streaming to a temporary
file. Apply the same controls to batch upload and test boundary sizes and
malformed files.

### P1 — Cross-store delete/upload operations are not atomic

**Evidence:** Paper metadata, local PDF storage, and Chroma vectors are updated
by separate operations in `backend/routers/papers.py`.

**Impact:** A mid-operation failure can leave orphaned files/vectors or a
metadata row that does not match the actual index.

**Recommendation:** Use explicit lifecycle states such as `processing` and
`deleting`, make cleanup idempotent, retain failure details, and provide a
reconciliation task that compares Supabase records, files, and vector IDs.

### P1 — Report persistence failures can be converted into apparent success

**Evidence:** `backend/services/report_store.py` logs a save exception and can
return an empty string.

**Impact:** A workflow may look complete to its caller while its expected report
was not persisted.

**Recommendation:** Propagate persistence failures or return an explicit
`persisted=false`/`needs_retry` result. Keep task status aligned with durable
output state.

### P1 — Legacy proposal review can rewrite claims without a post-review evidence check

**Evidence:** `backend/services/agents/proposal_graph.py` sends the full draft to
a review generation step; the acceptance check is based on output length, not a
claim/citation verification pass.

**Impact:** A stylistic rewrite can alter evidence-bearing language or citations
without revalidation.

**Recommendation:** Limit the step to style-only edits with source/evidence
context, or rerun citation and grounding checks after any rewrite. Consider
making the safer, gated pipeline the canonical proposal route.

### P1 — Final QA sees bounded excerpts rather than the complete draft

**Evidence:** `backend/services/agents/nodes/final_qa.py` bounds draft excerpts
to fit a context budget.

**Impact:** Important contradictions or unsupported claims in the middle of a
long section may not be reviewed.

**Recommendation:** Run deterministic and model-assisted checks per section or
per chunk, aggregate issues, and block or flag release based on a transparent
gate. Preserve an editable `needs_review` artifact if a gate fails.

### P1 — Workflow state is not durable across restarts or replicas

**Evidence:** Pipeline session state and the configured memory checkpoint
implementation are process-local in `backend/routers/pipeline.py`.

**Impact:** Restarts can lose work; different replicas cannot necessarily resume
each other's sessions.

**Recommendation:** Adopt a shared checkpointer (Postgres/Redis or another
supported persistent LangGraph backend), persist session ownership/status, and
test interruption/resume across worker restarts.

### P2 — Frontend and admin lint currently fail; no UI test command is configured

**Evidence:** `npm run lint` reports existing errors in both `front-end` and
`admin`, including explicit `any` types and React effect patterns. Their package
scripts provide lint/build but no UI test command.

**Impact:** Existing quality findings are not gated consistently, and UI
regressions in auth/session handling can pass without repeatable tests.

**Recommendation:** Fix lint incrementally in owned modules, establish a
zero-new-errors policy, and add focused tests for login/session restoration,
admin role denial, API failure/loading states, and core upload/chat flows. Run
these checks in CI.

### P2 — Missing frontend API URL silently targets localhost

**Evidence:** `front-end/lib/api.ts` uses a localhost backend default when
`NEXT_PUBLIC_API_URL` is absent.

**Impact:** A production build with a missing configuration may send visitors'
browser requests to their own machine.

**Recommendation:** Require an explicit API URL for production builds and show
a clear configuration failure; preserve localhost only for local development.

### P2 — Operational health and readiness have different meanings

**Evidence:** `/health` is used as the container liveness check; `/health/ready`
checks configured model/embedding availability. The latter reports
`inference_tested=false`.

**Impact:** A process can be alive while model or embedding features are
unavailable. Conversely, tying liveness to a temporary provider outage can
cause unnecessary restart loops.

**Recommendation:** Keep liveness independent of providers; use readiness for
traffic routing and add a separate scheduled smoke test that verifies one
embedding and one non-sensitive generation request.

## Verification snapshot

The following checks were run during this audit:

- Main frontend TypeScript check and production build: passed.
- Admin TypeScript check and production build: passed.
- Main frontend ESLint: failed on existing errors across components, including
  explicit `any` and React set-state-in-effect diagnostics.
- Admin ESLint: failed on existing errors, including explicit `any` and
  React set-state-in-effect diagnostics.
- Backend `pytest -q` from the host environment: collection failed because
  backend dependencies such as FastAPI, Pydantic, `python-dotenv`, LangGraph,
  PyMuPDF and `fpdf` are not installed in the host Python environment.
- Backend Docker image build using `backend/Dockerfile`: passed.
- Focused container run: approval-resume tests passed (5 tests); readiness
  contract tests passed (3 tests).
- Full backend container run before the last fixes: 329 passed and 4 failed.
  The two citation-agent failures have since been resolved by aligning the
  tests with the verifier's one-year tolerance and mocking its direct arXiv ID
  lookup; the focused citation tests passed (3 tests). The percentage-query
  ranking regression is still being addressed. One Supabase integration script
  requires credentials and is not runnable in this isolated check.

Build success is not a substitute for authorization tests, backend test
execution, or a provider-backed smoke test.

## Suggested order of work

1. Complete backend authentication and ownership checks, including report and
   pipeline resources.
2. Honor explicit workflow rejection and add tests for the approval state
   transitions.
3. Bound and validate PDF uploads; add cross-store reconciliation.
4. Persist pipeline checkpoints and session state.
5. Remove fake-success admin controls and enforce role checks on restored
   sessions.
6. Add backend and frontend CI gates; make lint/test failures visible and
   progressively reduce existing errors.
7. Build a human-labeled RAG evaluation set and report Recall@k, answer
   correctness, evidence support, abstention, latency, and cost.
8. Add OCR or clearly surface unsupported scanned PDFs; measure extraction
   coverage.
9. Verify production storage, backups, readiness, provider access, and
   authentication configuration before the viva demonstration.
