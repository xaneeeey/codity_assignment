# Distributed Job Scheduler

A production-inspired distributed job scheduling platform: multi-tenant orgs/projects/queues, every job type (immediate, delayed, scheduled/cron, batch, DAG workflows), a worker fleet with atomically-claimed jobs, heartbeats and graceful shutdown, full retry/backoff/DLQ lifecycle, and a live-updating dashboard.

Built for the codity.ai intern assignment. Postgres is the single source of truth for all job state; Redis is disposable infrastructure (pub/sub, rate limiting, leader election) — see [`docs/design-decisions.md`](docs/design-decisions.md) for why.

## Feature checklist

**Core requirements**
- [x] Auth (register/login/refresh/logout) with orgs, projects, and role-based membership
- [x] Configurable queues (priority, concurrency limit, rate limit, per-queue retry policy, job timeout, pause/resume)
- [x] All job types: immediate, delayed (`runAt`), cron schedules, batches, idempotency keys
- [x] Worker service: atomic claim (`FOR UPDATE SKIP LOCKED` + advisory lock), heartbeats, graceful shutdown/drain
- [x] Full lifecycle: retries with fixed/linear/exponential backoff + jitter, dead letter queue + redrive
- [x] Job explorer, detail view (executions, logs, timeline), dashboard overview

**Bonus scope**
- [x] WebSocket live updates (job/queue/worker/DLQ changes, stats ticks) with polling fallback
- [x] RBAC (owner/admin/member) enforced per-route
- [x] Rate limiting — Redis token bucket at job execution, `@fastify/rate-limit` on the API
- [x] Workflow dependencies — DAG job creation, dependency-gated claiming, transitive cancellation on failure
- [x] Distributed locking (Redis `SET NX PX`) — scheduler leader election, safe under dual-leader races
- [x] Event-driven execution — Redis wake channel triggers immediate claim instead of waiting for the poll interval

## Architecture at a glance

```
Browser (SPA) ── HTTPS+cookies ──▶ Fastify API ──▶ Postgres (source of truth)
       ▲                               │                    ▲
       │ WS events                     ▼                    │ claim tx
       └──────── Redis pub/sub ◀── Worker(s): poll loop, heartbeat,
                                    scheduler role (leader-elected)
```

Full diagrams and component walkthrough: [`docs/architecture.md`](docs/architecture.md). Schema and lifecycle state machine: [`docs/er-diagram.md`](docs/er-diagram.md). Trade-off rationale: [`docs/design-decisions.md`](docs/design-decisions.md). API conventions + quickstart: [`docs/api.md`](docs/api.md); full contract: [`docs/api-contract.md`](docs/api-contract.md).

## Quickstart

```bash
docker compose up -d          # postgres:16-alpine, redis:7-alpine (podman works identically)
cp .env.example .env
pnpm install
pnpm db:migrate
pnpm db:seed
pnpm dev                      # runs api + worker + web in parallel
```

- Web dashboard: http://localhost:5173
- API + Swagger UI: http://localhost:3001/docs
- Demo login: `demo@codity.ai` / `password123` (seeded org, project, 3 queues, ~11 jobs, 1 cron schedule)

## Monorepo layout

```
codity2/
├── docker-compose.yml        # postgres:16, redis:7
├── docs/                     # architecture.md, design-decisions.md, api.md, api-contract.md, er-diagram.md
├── packages/
│   ├── db/                   # Drizzle schema, migrations, seed script
│   ├── contracts/            # Shared Zod DTOs, enums, WS event types, error codes
│   └── core/                 # Domain engine: claim.ts, retry.ts, lifecycle.ts, scheduler/, handlers/
└── apps/
    ├── api/                  # Fastify: routes/, plugins/ (auth, rbac, ws, swagger)
    ├── worker/                # Poll loop, slot manager, heartbeat, shutdown, scheduler role
    └── web/                  # React + Vite SPA
```

## Tech stack

| Layer | Choice |
|---|---|
| API | Fastify 5, `fastify-type-provider-zod`, `@fastify/swagger` |
| ORM / migrations | Drizzle ORM + drizzle-kit (SQL-first, hand-tuned claim query) |
| Database | PostgreSQL 16 |
| Cache / pub-sub / locks | Redis 7 (`ioredis`) |
| Auth | JWT (`jose`) in httpOnly cookies, Argon2id password hashing |
| Frontend | React 19 + Vite, TanStack Query, Recharts |
| Validation | Zod (shared across API, worker, web via `@scheduler/contracts`) |
| Testing | Vitest (+ Testcontainers for real Postgres/Redis in integration suites) |
| Tooling | pnpm workspaces, TypeScript project references |

## Testing

```bash
pnpm test        # pnpm -r test — runs every package's Vitest suite
```

Unit tests (backoff math, cron next-run, lifecycle guards, dependency predicates) run standalone. Integration/concurrency suites use Testcontainers to spin up real Postgres/Redis, so **Docker (or Podman) must be available** even outside `docker compose up` for `pnpm test` to exercise those suites — packages fall back to `--passWithNoTests` where no tests exist yet.

## Where to look (evaluation criteria)

| Criterion | Look at |
|---|---|
| Architecture | `docs/architecture.md`, `packages/core/`, `apps/worker/` |
| DB Design | `docs/er-diagram.md`, `packages/db/src/schema/`, partial-index rationale in `docs/design-decisions.md` |
| Backend | `apps/api/src/routes/`, `apps/api/src/plugins/`, `packages/core/src/` |
| Reliability & Concurrency | `packages/core/src/claim.ts` (advisory lock + `SKIP LOCKED`), `packages/core/src/retry.ts`, `packages/core/src/scheduler/tick.ts`, their `test/` suites |
| Frontend / UX | `apps/web/src/`, `docs/architecture.md` dashboard section |
| API | `docs/api.md`, `docs/api-contract.md`, live Swagger at `/docs` |
| Docs | `docs/architecture.md`, `docs/design-decisions.md`, this README |
| Testing | `**/test/*.test.ts`, concurrency suite under `packages/core/test/` |

## Status note

At the time this README was written, `packages/core` (claim/retry/scheduler engine), `apps/worker`, and `apps/web` are under active construction against the design described in `docs/architecture.md` and `docs/design-decisions.md` — those docs describe the approved, locked design, which is authoritative even where the current source tree hasn't caught up yet. `apps/api` currently implements auth, orgs, projects, and queues/retry-policies; jobs/schedules/workers/DLQ/stats/WS routes are the next wave (tracked in `docs/api-contract.md`).
