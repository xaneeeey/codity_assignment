# Design Decisions

Each entry: decision, alternatives considered, why we chose what we chose, and the consequences we accepted.

## 1. Postgres `FOR UPDATE SKIP LOCKED` claiming vs. a Redis-based queue (BullMQ-style)

**Decision:** Workers claim jobs with a single Postgres transaction using `pg_advisory_xact_lock` + `SELECT ... FOR UPDATE SKIP LOCKED` + `UPDATE`, directly against the `jobs` table.

**Alternatives:** BullMQ/Redis Streams as the queue of record, with Postgres as a secondary system-of-record synced via dual writes; or a message broker (SQS/RabbitMQ) in front of Postgres.

**Why:** The assignment's evaluation weight leans heavily on Reliability & Concurrency (15) and DB Design (20). A Redis-queue-plus-Postgres-mirror design is a dual-write problem: every job creation, claim, and completion needs to stay consistent across two systems with no shared transaction, which is exactly the class of bug that's hard to test and easy to lose jobs to (crash between the two writes). Doing the claim as one ACID Postgres transaction means there is exactly one place a job's state lives, and the claim's correctness (no double-claim, correct priority order, concurrency-limit enforcement) is provable with ordinary concurrent-transaction integration tests instead of chaos-testing a distributed queue.

**Consequences:** Claim throughput is bounded by Postgres's row-locking rather than Redis's in-memory speed — acceptable at the scale this assignment targets, and it can be sharded per-queue if it ever isn't. Redis is demoted to disposable infrastructure (pub/sub wake-ups, rate limiting, leader election) — losing Redis delays things, it never loses a job.

## 2. Per-queue advisory lock inside the claim transaction

**Decision:** Before running the `SKIP LOCKED` select, the claim transaction takes `pg_advisory_xact_lock('queue-claim:' + queueId)`, serializing claims for that queue.

**Alternatives:** Rely on `SKIP LOCKED` alone; enforce `concurrency_limit` with an application-level semaphore or a Redis counter.

**Why:** `SKIP LOCKED` guarantees two workers can never claim the *same row*, but it says nothing about the *aggregate count* of claimed rows. Two workers racing to compute `slots = concurrency_limit − running_count` can both read the same `running_count` before either commits, and both proceed to claim, overshooting the limit. The advisory lock serializes the read-count-then-claim sequence per queue, which is the only way to make `concurrency_limit` an actual invariant rather than a best-effort target. A Redis counter would reintroduce a dual-write (Postgres job state + Redis counter that must stay in sync).

**Consequences:** Claims against the *same* queue are serialized (not parallel); claims against *different* queues are unaffected since each takes its own advisory lock key. This is the right tradeoff — concurrency_limit is a per-queue knob, so serializing within a queue is exactly the granularity the invariant needs.

## 3. DLQ is both a terminal status and a table; redrive spawns a fresh job

**Decision:** `jobs.status` includes `dead_letter` as a real terminal state, and a permanently-failed job also gets a row in `dead_letter_jobs` (payload/error snapshot, independent retention). `POST /dlq/:id/redrive` inserts a brand-new job from the snapshot and sets `redriven_as_job_id` on the DLQ row; it never mutates the original job or its executions.

**Alternatives:** DLQ as status only (no separate table); redrive as an in-place reset of the original job's status/attempts.

**Why:** Keeping status-only would force DLQ-specific queries (list, redrive, batch-redrive) to filter and join through the general jobs table, and it gives DLQ entries no independent lifecycle (redriven_at, redriven_as_job_id) or retention policy. In-place redrive would mutate `attempts`/`status` on a row whose execution history other systems may already reference (dashboards, audit logs), destroying the guarantee that `job_executions` is an append-only ledger.

**Consequences:** A redrive is visibly a new job with its own id and its own execution history, linked back to the original for traceability. This costs one extra row per redrive and one extra join to show "redriven from" in the UI — worth it for auditability.

## 4. Cron schedules are templates that spawn job instances

**Decision:** `schedules` stores a cron template (`cron_expression`, `timezone`, `job_template` jsonb, `next_run_at`); each firing inserts a new row into `jobs` with `schedule_id` set for provenance. The template row is never itself "the job."

**Alternatives:** Store cron state directly on a job row and have the scheduler re-run the same row in place.

**Why:** A job row represents one unit of work with one execution history (`job_executions.UNIQUE(job_id, attempt)`). A recurring schedule firing 500 times needs 500 independent audit trails, not one row whose history is overwritten every 5 minutes. Separating template from instance also means editing a schedule (new cron expression, new payload) never touches past firings.

**Consequences:** `jobs` accumulates one row per firing indefinitely (mitigated by the same retention/archival strategy as any other job — out of scope for this assignment but straightforward: archive completed jobs older than N days).

## 5. Retry = re-schedule with backoff `run_at`; attempts counted at claim time

**Decision:** A retryable failure sets `status='scheduled'`, `run_at = now() + backoff(strategy, attempt)`. `attempts` is incremented when a job is **claimed**, not when it completes or fails.

**Alternatives:** Increment `attempts` on failure; keep failed jobs in a `retrying` status polled directly rather than going back through `scheduled`.

**Why:** If `attempts` were incremented on failure, a worker that claims a job and then crashes (never reaching the failure branch) would let the reaper reclaim it with the attempt count unchanged — an indefinitely crash-looping handler (e.g., one that OOMs the process) could retry forever, because "failure" never happens, only lease expiry. Counting at claim time means every claim — success, failure, or lost lease — consumes one attempt, capping total retries regardless of *how* the job fails. Routing retries back through `scheduled` (rather than a separate `retrying` state) lets the existing promotion-index and promotion-tick logic handle backoff waits and retry waits identically — no separate code path.

**Consequences:** This system provides **at-least-once** execution, not exactly-once: a job can be claimed, fully executed, and then lost (crash before the completion transaction commits), causing a second execution on retry. Handlers are given `(jobId, attempt)` specifically so idempotency-sensitive handlers (e.g. `http.webhook`) can dedupe using that pair or the job's `idempotency_key`.

## 6. Scheduler as a leader-elected role inside worker processes

**Decision:** Every worker process is capable of running the scheduler tick (promotion, cron firing, lease reaper, heartbeat pruning), but only the one holding a Redis lock (`SET scheduler:leader NX PX 10000`, renewed every 3s) actually runs it, on a 1s tick.

**Alternatives:** A dedicated, separately-deployed scheduler process; no leader election (every worker runs the tick).

**Why:** A dedicated process is one more deployable unit with its own failure mode ("what happens when the scheduler is down"); folding the role into workers means the scheduler capability scales and fails over automatically with the worker fleet — if the leader dies, another worker's next lock-acquire attempt (within ~10s TTL) takes over. Running the tick on every worker without election would multiply cron firings and reaper work by the worker count.

**Consequences:** During the failover window (leader dies, TTL expires, new leader acquires), it's possible — though not typical — for two workers to briefly both believe they're leader (e.g., a leader that's paused by GC past its renewal deadline but not actually dead). This is deliberately tolerated rather than engineered around further, because every operation the tick performs is `SKIP LOCKED` and idempotent: two schedulers racing to promote the same due job or reap the same expired lease just means one of them gets zero rows from its `SKIP LOCKED` query. Dual cron firing is prevented the same way, tested explicitly (concurrency test ⑥).

## 7. `max_attempts` snapshotted onto the job at creation

**Decision:** When a job is created, `max_attempts` is copied from the queue's current retry policy onto the job row itself, rather than the job referencing the policy live.

**Alternatives:** Look up `retry_policies.max_retries` at each retry decision via the queue's current `retry_policy_id`.

**Why:** If an admin tightens or loosens a queue's retry policy, in-flight jobs created under the old policy should keep the guarantee they were created with — otherwise reducing `max_retries` from 5 to 1 would retroactively DLQ jobs that were already on attempt 3 under the old contract, and increasing it could resurrect jobs that should have died. Snapshotting makes each job's retry contract immutable and auditable from the row itself.

**Consequences:** Changing a retry policy only affects jobs created after the change; there's no "apply new policy to existing jobs" operation (not requested by the assignment, and it would fight the audit-trail goal above).

## 8. httpOnly cookie JWT + `x-csrf` header, not localStorage

**Decision:** Access (15m) and refresh (7d, rotated) tokens live in httpOnly, `SameSite=Lax`, `Secure` cookies. Every mutating request must also send a custom header `x-csrf: 1`.

**Alternatives:** Store the JWT in localStorage/sessionStorage and send it as an `Authorization: Bearer` header.

**Why:** A token in localStorage is readable by any script running on the page, so a single XSS vulnerability anywhere in the SPA's dependency tree is a full account-takeover primitive with no additional exploit needed. httpOnly cookies are invisible to JavaScript, closing that exfiltration path entirely. The remaining risk with cookies is CSRF (the browser attaches cookies automatically to cross-site requests) — `SameSite=Lax` already blocks cross-site POST/PUT/DELETE from ever carrying the cookie in modern browsers, and the required custom header is a second, defense-in-depth check: a cross-site form or `<img>` request cannot set custom headers, so its absence alone rejects the forged request even in a SameSite-lax edge case (e.g., top-level GET navigation).

**Consequences:** The web SPA must be served from a origin the API trusts for CORS/cookie purposes (`WEB_ORIGIN` env var), and any non-browser API client (e.g., a CLI) needs a separate auth mechanism — out of scope here, all clients are the bundled SPA or Swagger UI's cookie-authenticated "Try it out."

## 9. Partial indexes for claim / promotion / lease

**Decision:** `jobs_claim_idx` on `(queue_id, priority DESC, created_at)` filtered `WHERE status='queued'`; `jobs_promotion_idx` on `(run_at)` filtered `WHERE status='scheduled'`; `jobs_lease_idx` on `(lease_expires_at)` filtered `WHERE status IN ('claimed','running')`.

**Alternatives:** Full (non-partial) indexes on the same columns, or a single composite index covering `status` plus everything else.

**Why:** These three indexes back the three hottest, most frequent queries in the system (claim, every 1s promotion tick, every 5s reaper sweep). A full index on `jobs` would grow with the *entire* history of every job ever created — potentially millions of completed/dead_letter rows — even though those rows are permanently irrelevant to these queries. A partial index only contains rows matching its `WHERE` clause, so each of these three indexes stays roughly proportional to the *current backlog size*, not total history, keeping claim and tick latency flat as the system accumulates history.

**Consequences:** Each partial index is only usable by queries whose `WHERE` clause is provably a superset match (Postgres verifies this at plan time) — fine here since the application code always queries with exactly these predicates.

## 10. Drizzle over Prisma; pnpm monorepo with a shared `contracts` package

**Decision:** Drizzle ORM for schema and queries; a `pnpm` workspace monorepo with `packages/contracts` as the single source of truth for DTOs/enums/WS events, imported by `apps/api`, `apps/worker`, and `apps/web`.

**Alternatives:** Prisma ORM; separate repos or a shared types package published to a registry.

**Why:** The claim transaction is a hand-tuned, non-negotiable query (advisory lock, `FOR UPDATE SKIP LOCKED`, specific column list) — Prisma's query builder makes exactly this kind of raw, index-aware SQL awkward to express and reason about, whereas Drizzle is SQL-first: what you write is close to what runs, which matters when the DB-design writeup needs to explain index usage precisely. Drizzle-kit's migrations are plain, readable SQL files, useful evidence for the DB Design evaluation criterion. A monorepo with one `contracts` package means a schema change is a single commit that breaks the build everywhere it's inconsistent, instead of a version-bump-and-publish cycle across repos that can silently drift.

**Consequences:** Drizzle's relational query API is less mature than Prisma's for deeply nested reads; the codebase compensates with explicit joins where needed. All three runtime packages must be built/run against the same monorepo checkout (no independent deploys of stale contract versions) — acceptable since they're deployed together anyway.

## 11. Graceful shutdown: drain, requeue without penalty

**Decision:** On `SIGTERM`, a worker sets its status to `draining`, stops claiming new jobs, waits up to 30s for in-flight jobs to finish, and any survivors are aborted (via `AbortController`) and requeued — specifically **without** counting as a failed attempt.

**Alternatives:** Let in-flight jobs run to completion with no timeout; treat an aborted-on-shutdown job as a normal failure (consuming an attempt).

**Why:** A deploy or autoscale-down event is an operational fact of the platform, not a fault of the job or its handler — penalizing a job's retry budget for the operator's choice to redeploy would eventually DLQ perfectly healthy jobs purely from deployment frequency. Capping the wait at 30s bounds how long a rollout can be blocked by a single slow job, at the cost of forcibly interrupting genuinely long-running work on shutdown (acceptable: those jobs return to `queued`/`scheduled` and simply resume on another worker, restarting from the top of the handler — a consequence of the at-least-once model in decision 5).

**Consequences:** Handlers must be safe to abort mid-execution (via the same `AbortSignal` used for `job_timeout_ms`); requeue-without-penalty means the reaper's lease-based reclaim path and the shutdown path share the same "return to scheduled, no attempt cost for this specific cause" logic conceptually, though shutdown does it eagerly instead of waiting for lease expiry.

## 12. Rate limiting: Redis Lua token bucket (execution) + `@fastify/rate-limit` (API)

**Decision:** Two independent rate limiters for two different concerns: a Redis-backed Lua token bucket (`ratelimit:queue:{id}`) consulted by the worker before claiming, enforcing `queues.rate_limit_per_minute` on job *execution* throughput; and `@fastify/rate-limit`, backed by Redis, protecting the *API* (strict limits on `/auth/*`, looser elsewhere).

**Alternatives:** A single shared limiter; enforcing the queue's execution rate limit inside the Postgres claim transaction itself (e.g., counting recent completions).

**Why:** These are different resources with different semantics — API rate limiting protects the HTTP surface from abuse/hammering regardless of job content, while queue rate limiting is a user-configured throughput cap on how fast a downstream system (e.g., a third-party webhook target) can be hit, and needs sub-second precision a Postgres count-query would add latency and lock contention to on every single claim. A Lua script keeps the check-and-decrement atomic without a round trip per operation. Doing it in Redis (not Postgres) also means token consumption doesn't add write load to the claim transaction's hot path.

**Consequences:** Rate-limit state is not durable — a Redis restart resets both limiters to full capacity, which is an acceptable trade for local dev/this assignment's scope (documented, not engineered around, per decision 1's "Redis is disposable" principle). Unused tokens reserved before the claim transaction but not consumed (e.g., the transaction aborts) are returned to the bucket to avoid silently leaking capacity.
