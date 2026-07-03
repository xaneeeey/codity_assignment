# Distributed Job Scheduler

A production-inspired distributed job scheduling platform: multi-tenant orgs/projects/queues, every job type (immediate, delayed, scheduled/cron, batch, DAG workflows), a worker fleet with atomically-claimed jobs, heartbeats and graceful shutdown, a full retry/backoff/DLQ lifecycle, and a live-updating dashboard.

Built for the codity.ai intern assignment. Postgres is the single source of truth for all job state; Redis is disposable infrastructure (pub/sub, rate limiting, leader election) — see [`docs/design-decisions.md`](docs/design-decisions.md) for why.

**Contents:** [Quickstart](#quickstart) · [Demo workspace](#the-demo-workspace) · [Features](#feature-checklist) · [Architecture](#architecture-at-a-glance) · [How a job runs](#how-a-job-runs) · [Layout](#monorepo-layout) · [Stack](#tech-stack) · [Configuration](#configuration) · [Testing](#testing) · [Try it yourself](#things-worth-trying) · [Evaluation map](#where-to-look-evaluation-criteria)

## Quickstart

Prerequisites: Node ≥ 20, pnpm, Docker or Podman.

```bash
docker compose up -d          # postgres:16-alpine, redis:7-alpine (podman run works identically)
cp .env.example .env
pnpm install
pnpm db:migrate
pnpm db:seed                  # populates the demo workspace (safe to re-run any time)
pnpm dev                      # api (:3001) + worker + web (:5173) in parallel
```

| Where | URL |
|---|---|
| Dashboard | http://localhost:5173 |
| API — Swagger UI | http://localhost:3001/docs |
| OpenAPI JSON | http://localhost:3001/docs/json |

## The demo workspace

The login page has a **“Sign in with the demo account”** button — one click drops you into a workspace that is already alive:

| Account | Credentials | Role |
|---|---|---|
| `demo@codity.ai` | `password123` | **owner** — full access, can manage members/queues/policies |
| `sam@codity.ai` | `password123` | **member** — read + create jobs; use it to see RBAC denials in the UI |

What's inside (recreated fresh on every `pnpm db:seed`):

- **4 queues** with different personalities: `emails` (high priority, concurrency 5), `reports` (concurrency 2, linear backoff), `webhooks` (rate-limited to 60/min), and `image-processing` (**paused** — resume it from the UI to release a waiting job)
- **~130 jobs across every lifecycle status** — an hour of completed/failed history feeding the throughput chart, queued work the live worker picks up on boot, a delayed job, a cancelled job, and jobs mid-retry
- **A live retry → DLQ demo**: one seeded job fails twice then succeeds; another fails forever and dead-letters in front of you
- **Dead Letter Queue** with several entries, one already redriven (linked to its replacement job)
- **A pending 4-node workflow DAG** (`fetch → aggregate + render → publish`) whose root is delayed, so you can watch dependents sit in `waiting_deps` until it completes
- **3 cron schedules** (one firing every 5 minutes, one weekly in a non-UTC timezone, one disabled)
- **Execution history with logs** on every attempt — open any completed job to see its timeline
- **An offline worker with heartbeat history** alongside the live one that registers when `pnpm dev` starts

> The seeded history covers the 60 minutes before seeding. If the overview chart looks sparse after leaving the stack idle for hours, just run `pnpm db:seed` again — it wipes and rebuilds only the demo org.

## Feature checklist

**Core requirements**
- [x] Auth (register/login/refresh/logout) with orgs, projects, and role-based membership
- [x] Configurable queues (priority, concurrency limit, rate limit, per-queue retry policy, job timeout, pause/resume)
- [x] All job types: immediate, delayed (`runAt`/`delayMs`), cron schedules, batches, idempotency keys
- [x] Worker service: atomic claim (`FOR UPDATE SKIP LOCKED` + advisory lock), heartbeats, graceful shutdown/drain
- [x] Full lifecycle: retries with fixed/linear/exponential backoff + jitter, dead letter queue + redrive
- [x] Job explorer, detail view (executions, logs, timeline), dashboard overview, worker monitoring

**Bonus scope**
- [x] WebSocket live updates (job/queue/worker/DLQ changes, stats ticks) with automatic polling fallback
- [x] RBAC (owner/admin/member) enforced per-route, visible in the Settings UI
- [x] Rate limiting — Redis token bucket at job execution, `@fastify/rate-limit` on the API (stricter on auth)
- [x] Workflow dependencies — DAG creation in one transaction, dependency-gated claiming, transitive cancellation on failure
- [x] Distributed locking (Redis `SET NX PX`) — scheduler leader election, safe under dual-leader races
- [x] Event-driven execution — Redis wake channel triggers immediate claiming instead of waiting out the poll interval

## Architecture at a glance

```
Browser (SPA) ── cookies + WS ──▶ Fastify API ─────▶ Postgres (single source of truth)
       ▲                             │ ▲                     ▲
       │ live events                 ▼ │ reads               │ claim/complete tx
       └────────── Redis pub/sub ◀── Worker fleet: poll loop, slot manager, heartbeats,
                   (events, wake,    scheduler role (leader-elected): promotes delayed
                    rate limits,     jobs, fires cron, reaps expired leases
                    leader lock)
```

The claim path is the heart of the system — one ACID transaction per claim:

1. `pg_advisory_xact_lock(queue)` serializes claimers per queue (SKIP LOCKED alone prevents double-claiming a *job*, but not two workers each seeing "one slot free")
2. Re-check `is_paused` and count active jobs under the lock → available slots
3. Take rate-limit tokens from a Redis Lua token bucket (returned if unused)
4. `SELECT … WHERE status='queued' ORDER BY priority DESC, created_at LIMIT n FOR UPDATE SKIP LOCKED` → flip to `claimed` with a 60s lease
5. Insert one `job_executions` row per claim — `UNIQUE(job_id, attempt)` makes double execution structurally unrecordable

Deep dives: [`docs/architecture.md`](docs/architecture.md) (diagrams + component walkthrough) · [`docs/er-diagram.md`](docs/er-diagram.md) (schema + lifecycle state machine) · [`docs/design-decisions.md`](docs/design-decisions.md) (12 trade-offs with alternatives) · [`docs/api.md`](docs/api.md) (conventions + curl quickstart) · [`docs/api-contract.md`](docs/api-contract.md) (full endpoint contract).

## How a job runs

`POST /queues/:id/jobs` → row in `jobs` (`queued`, or `scheduled` if delayed, or `waiting_deps` if it has dependencies) → Redis wake ping → an idle worker claims it atomically, executes the handler (`sleep`, `echo`, `fail-n-times`, `http.webhook`) under an `AbortController` timeout → on success, one transaction completes the job, flushes buffered logs, promotes any dependents whose dependencies are all complete, and publishes a WS event. On failure, the retry policy decides: re-schedule with backoff (`fixed` / `linear` / `exponential` ± jitter) or, when attempts are exhausted, move to the DLQ and transitively cancel dependents. Crashed workers never strand jobs — leases expire and the reaper routes them through the same retry decision, with the attempt already counted so crash-looping payloads can't retry forever.

## Monorepo layout

```
codity2/
├── docker-compose.yml        # postgres:16, redis:7
├── docs/                     # architecture, design decisions, API contract, ER diagram
├── packages/
│   ├── contracts/            # Shared Zod DTOs, enums, WS event types, error codes
│   ├── db/                   # Drizzle schema, migrations, demo seed
│   └── core/                 # Domain engine: claim, retry, lifecycle, DLQ, deps, scheduler, handlers
└── apps/
    ├── api/                  # Fastify: REST routes, RBAC, Swagger, WS gateway
    ├── worker/               # Poll loop, slot manager, heartbeat, graceful shutdown, scheduler role
    └── web/                  # React + Vite dashboard (8 pages, live updates)
```

## Tech stack

| Layer | Choice | Why (short version) |
|---|---|---|
| API | Fastify 5 + `fastify-type-provider-zod` + `@fastify/swagger` | Zod schemas double as runtime validation **and** OpenAPI docs |
| ORM | Drizzle + drizzle-kit | SQL-first — the hot claim path is hand-tuned SQL, not ORM-generated |
| Database | PostgreSQL 16 | `FOR UPDATE SKIP LOCKED`, advisory locks, partial indexes |
| Pub/sub, locks, buckets | Redis 7 (`ioredis`) | Disposable — losing Redis loses no job state |
| Auth | `jose` JWT in httpOnly cookies + Argon2id | No tokens in localStorage; CSRF via SameSite + custom header |
| Frontend | React 19, Vite, TanStack Query, Recharts | Query cache is the single source of UI truth; WS just invalidates it |
| Validation | Zod v4, shared via `@scheduler/contracts` | One schema source for API, worker, and web |
| Testing | Vitest against **real** Postgres + Redis | Concurrency claims are proven, not mocked |

## Configuration

All configuration is environment variables, validated with Zod at startup (fail-fast). Copy `.env.example` and adjust:

| Variable | Default | Used by |
|---|---|---|
| `DATABASE_URL` | `postgres://scheduler:scheduler@localhost:5432/scheduler` | api, worker, tests |
| `REDIS_URL` | `redis://localhost:6379` | api, worker |
| `JWT_SECRET` | — (required, min 16 chars) | api |
| `API_PORT` / `WEB_ORIGIN` | `3001` / `http://localhost:5173` | api (CORS + cookies) |
| `WORKER_CONCURRENCY` | `5` | worker slot count |
| `WORKER_QUEUES` | *(empty = all queues)* | comma-separated queue names |
| `SCHEDULER_ENABLED` | `true` | worker hosts the scheduler role |

## Testing

```bash
pnpm test        # runs every package's Vitest suite (~110 tests)
```

Integration and concurrency suites run against the **real local Postgres and Redis** from `docker compose up` (each test file creates and migrates its own scratch database — no shared state, no mocks for the parts that matter). Highlights:

| Suite | Proves |
|---|---|
| `packages/core/test/claim.test.ts` | 200 jobs × 10 concurrent claimers → each job claimed exactly once; concurrency limits never overshoot; strict priority order |
| `packages/core/test/lifecycle.test.ts` | retry backoff timing, DLQ move, redrive, DAG promotion and transitive cancellation |
| `packages/core/test/scheduler.test.ts` | two schedulers racing on a due cron → exactly one job (SKIP LOCKED proof); lease reaping |
| `apps/worker/test/shutdown.test.ts` | SIGTERM mid-flight → drains, requeues without penalty, nothing left `claimed` |
| `apps/api/test/*` | cookie auth flow, RBAC 403 matrix, validation envelopes, cursor pagination stability, idempotency dedup, WS auth + delivery |

## Things worth trying

1. **Watch a retry happen**: Jobs → filter `fail-n-times` → open the one with `failuresBeforeSuccess: 2` — its timeline shows failed attempts with backoff gaps, then success.
2. **Redrive the DLQ**: Dead Letters → pick an entry → Redrive → follow the link to the fresh job.
3. **Resume the paused queue**: Queues → `image-processing` → Resume — the waiting job completes within a second (event-driven wake, not polling).
4. **Kill the worker mid-job**: `kill -TERM <worker pid>` while sleeps are running — status flips to *draining*, in-flight jobs finish or requeue, nothing sticks in `claimed`.
5. **Scale out**: run a second worker (`pnpm --filter @scheduler/worker dev`) — both appear on the Workers page; the leader lock keeps exactly one scheduler.
6. **Feel the RBAC**: log in as `sam@codity.ai` and try to pause a queue or edit a retry policy.

## Where to look (evaluation criteria)

| Criterion | Look at |
|---|---|
| Architecture | [`docs/architecture.md`](docs/architecture.md), `packages/core/`, `apps/worker/` |
| DB Design | [`docs/er-diagram.md`](docs/er-diagram.md), `packages/db/src/schema/`, partial-index rationale in [`docs/design-decisions.md`](docs/design-decisions.md) |
| Backend | `apps/api/src/routes/`, `apps/api/src/plugins/`, `packages/core/src/` |
| Reliability & Concurrency | `packages/core/src/claim.ts`, `retry.ts`, `scheduler/tick.ts` + their test suites |
| Frontend / UX | `apps/web/src/`, demo workspace above |
| API | [`docs/api.md`](docs/api.md), [`docs/api-contract.md`](docs/api-contract.md), live Swagger at `/docs` |
| Docs | `docs/`, this README |
| Testing | table above; `**/test/*.test.ts` |
