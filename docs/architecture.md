# Architecture

## System overview

```mermaid
flowchart TB
    browser["Browser<br/>React SPA (web)"]

    subgraph api["apps/api — Fastify"]
        rest["REST /api/v1"]
        ws["WS gateway /api/v1/ws"]
    end

    subgraph worker["apps/worker — N processes"]
        poll["Poll loop + slot manager"]
        hb["Heartbeat (15s)"]
        sched["Scheduler role<br/>(leader-elected)"]
    end

    pg[("PostgreSQL<br/>source of truth")]
    redis[("Redis<br/>pub/sub · rate limit · leader lock")]

    browser -- "HTTPS, cookies" --> rest
    browser <-- "live events" --> ws

    rest -- "reads/writes" --> pg
    rest -- "SET NX PX / token bucket" --> redis

    poll -- "claim tx: advisory lock +\nFOR UPDATE SKIP LOCKED" --> pg
    hb -- "extend lease, telemetry" --> pg
    sched -- "promote / cron / reap\n(SKIP LOCKED, idempotent)" --> pg
    sched -- "leader lock SET NX PX" --> redis

    pg -- "post-commit PUBLISH\nevents:project:{id}" --> redis
    redis -- "wake:queue:{id}" --> poll
    redis -- "events:project:{id}" --> ws
    ws -- "job.changed / queue.changed /\nworker.changed / dlq.added / stats.tick" --> browser
```

The worker never calls the API. Claiming, heartbeats, and lifecycle transitions are direct Postgres transactions issued from `packages/core`, shared by `apps/worker` — claiming has to be one ACID operation (advisory lock + `SELECT ... FOR UPDATE SKIP LOCKED` + `UPDATE`), and routing it through HTTP would either split that transaction across two processes or force the API to hold a DB connection open per in-flight claim request. Redis never holds job state; it is disposable — losing it delays wake-ups and rate-limit precision but does not lose jobs, because Postgres is the only durable store.

## Components

### `packages/db`
Drizzle schema (one file per table group: `auth.ts` users/orgs/members/projects, `queues.ts` queues/retry-policies/schedules, `jobs.ts` jobs/executions/logs/dependencies/DLQ, `workers.ts` workers/heartbeats), drizzle-kit migrations, and `seed.ts`. This package owns the only definition of table shape; every other package imports types from here or from `@scheduler/contracts`, never redeclares them.

### `packages/contracts`
Zod DTOs and enums shared by `api`, `worker`, and `web` — request/response bodies (`dto/*.ts`), the WS event union (`ws.ts`), and the error-code enum (`errors.ts`). One source of truth means the frontend and both backend processes fail to compile, not fail at runtime, when a shape changes.

### `packages/core`
The domain engine — the only code that is allowed to touch job lifecycle state. Planned modules: `claim.ts` (advisory lock + SKIP LOCKED claim transaction), `retry.ts` (pure backoff math, no I/O), `lifecycle.ts` (status transition guards), `scheduler/tick.ts` (leader-elected promotion/cron/reaper), `leases.ts`, `dependencies.ts` (DAG promotion/cancellation), `events.ts` (Redis publish helpers), `ratelimit.ts` (Lua token bucket), `handlers/` (`sleep`, `echo`, `fail-n-times`, `http.webhook`). Both `apps/api` (for synchronous actions like retry/cancel/redrive) and `apps/worker` (for claim/execute/complete) call into `core` rather than duplicating queries — this is what keeps the claim/retry/DLQ invariants enforced in one place.

### `apps/api`
Fastify 5 + `fastify-type-provider-zod`, so the same Zod schemas that validate requests also generate the OpenAPI document served at `/docs`. Plugins: cookie-based auth (JWT access/refresh), RBAC guard, WS gateway, Swagger. Routes are thin — they parse/authorize, then call `core` or run simple CRUD through Drizzle. As of this writing `routes/auth.ts`, `routes/orgs.ts`, `routes/projects.ts`, `routes/queues.ts` are implemented; jobs/schedules/workers/DLQ/stats/WS routes are the next wave per `api-contract.md`.

### `apps/worker`
The poll loop, slot manager, heartbeat, graceful shutdown, and (when elected leader) the scheduler tick. Multiple worker processes are the unit of horizontal scaling; any of them may hold the scheduler leader lock at a given moment. Not yet implemented at time of writing (`apps/worker/src` scaffold only) — behavior described here is the approved design.

### `apps/web`
React + Vite SPA (TanStack Router/Query, Recharts, native WebSocket client). Not yet scaffolded at time of writing; see the assignment plan for the eight-page dashboard spec. TanStack Query remains the source of truth for UI state — WS messages invalidate/patch query keys rather than being rendered directly, so a dropped socket degrades to polling instead of a frozen UI.

## Job lifecycle

The full state diagram lives in [`er-diagram.md`](./er-diagram.md#job-lifecycle). Walkthrough of one job hitting failure, retry, and DLQ:

1. `POST /queues/:queueId/jobs` inserts a `jobs` row. No dependencies and no `runAt` ⇒ `status='queued'` immediately, visible to the claim index.
2. A worker's claim transaction (advisory-locks the queue, re-reads config, computes free slots, then `SELECT ... FOR UPDATE SKIP LOCKED` + `UPDATE`) claims it: `status='claimed'`, `attempts` incremented to 1, `locked_by` set, `lease_expires_at = now() + 60s`. A `job_executions` row is inserted (`attempt=1`, `status='running'`).
3. The handler runs under an `AbortController` scoped to `job_timeout_ms`. Suppose it throws.
4. `core/retry.ts` decides: `attempts (1) < max_attempts` snapshot on the job, so the outcome is retry-with-backoff, not DLQ. In one transaction: the execution row is closed (`status='failed'`, error payload), the job goes back to `status='scheduled'` with `run_at = now() + backoff(strategy, attempt)`, and a `job.changed` event is queued for post-commit publish.
5. The scheduler's 1s promotion tick later finds `run_at <= now()` and flips the job to `queued`, publishing `wake:queue:{id}` so an idle worker claims it immediately instead of waiting for the next poll.
6. The job is claimed again (`attempts` → 2). If it fails again and `attempts (2) < max_attempts`, repeat step 4 with a larger backoff. If this was the final allowed attempt (`attempts == max_attempts`), the outcome instead is: job → `status='dead_letter'`, a `dead_letter_jobs` row is inserted with a payload/error snapshot, and any dependents are transitively cancelled with `DEPENDENCY_FAILED`.
7. An operator inspects the DLQ entry and calls `POST /dlq/:dlqId/redrive`. This does not resurrect the dead job — it inserts a brand-new `jobs` row from the DLQ snapshot and links `redriven_as_job_id` back on the DLQ row. The original job and its execution history are never mutated, which is what keeps the executions table an honest audit trail.

Because `attempts` is incremented at **claim time** (step 2), not at completion time, a worker that crashes mid-execution still counts toward the attempt budget when the lease expires and the reaper reclaims the job — otherwise a crash-looping handler could retry forever.

## Sequence: claim → execute → complete

```mermaid
sequenceDiagram
    participant W as Worker (poll loop)
    participant PG as Postgres
    participant H as Handler
    participant R as Redis

    W->>PG: BEGIN
    W->>PG: pg_advisory_xact_lock('queue-claim:'+queueId)
    W->>PG: SELECT queue config FOR UPDATE (check is_paused)
    W->>R: consume rate-limit tokens (Lua, pre-tx)
    W->>PG: SELECT ... WHERE status='queued'\nORDER BY priority DESC, created_at\nLIMIT n FOR UPDATE SKIP LOCKED
    W->>PG: UPDATE jobs SET status='claimed', locked_by, attempts+1, lease_expires_at
    W->>PG: INSERT job_executions (attempt, status='running')
    W->>PG: COMMIT
    W->>H: run handler(payload, {jobId, attempt}, AbortSignal(job_timeout_ms))
    H-->>W: success | throw | timeout
    W->>PG: BEGIN
    W->>PG: UPDATE job_executions SET status, finished_at, duration_ms, result/error
    W->>PG: UPDATE jobs SET status=completed|scheduled|dead_letter (+ dependency promotion)
    W->>PG: COMMIT (publishes job.changed post-commit)
    W->>R: PUBLISH events:project:{id} job.changed
```

## Sequence: lease-expiry reclaim

```mermaid
sequenceDiagram
    participant W1 as Worker A (dies mid-job)
    participant S as Scheduler (leader)
    participant PG as Postgres
    participant W2 as Worker B (idle)
    participant R as Redis

    Note over W1,PG: Worker A claimed a job, lease_expires_at = now()+60s, then crashed
    loop every 5s
        S->>PG: SELECT jobs WHERE lease_expires_at < now()\nAND status IN ('claimed','running')\nFOR UPDATE SKIP LOCKED
        alt lease expired
            S->>PG: UPDATE job_executions SET status='lost' WHERE job_id=...
            S->>PG: apply same retry decision as a failure\n(attempts already counted at claim time)
            S->>PG: UPDATE jobs SET status='scheduled'|'dead_letter', locked_by=NULL
            S->>R: PUBLISH events:project:{id} job.changed
        end
    end
    Note over S,PG: Next promotion tick moves it to 'queued' at its backoff run_at
    S->>R: PUBLISH wake:queue:{id}
    R-->>W2: wake:queue:{id}
    W2->>PG: claim tx (as above) — different worker, same job
```

The reaper runs as part of the leader-elected scheduler tick, so exactly one process reclaims a given expired lease at a time (`FOR UPDATE SKIP LOCKED` also protects this query against a brief dual-leader window during failover).
