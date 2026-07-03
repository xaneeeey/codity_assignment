# API Contract (source of truth for backend + frontend agents)

Base: `/api/v1`. Auth: httpOnly cookies (`access_token`, `refresh_token`); every mutating request MUST send header `x-csrf: 1`. Zod schemas for bodies live in `@scheduler/contracts`.

## Conventions

- List responses: `{ "data": [...], "nextCursor": string | null }` (cursor pagination via `?cursor=&limit=`; default limit 25, max 100). Non-paginated lists omit `nextCursor`.
- Errors: `{ "error": { "code": "VALIDATION_ERROR"|"UNAUTHORIZED"|"FORBIDDEN"|"NOT_FOUND"|"CONFLICT"|"RATE_LIMITED"|"INTERNAL", "message": string, "details"?: [{path, message}] } }`
- Timestamps: ISO 8601 strings. IDs: UUIDs.
- RBAC: `member` = read + create jobs/workflows; `admin` = + queue/schedule/policy config, retry, cancel, redrive, pause; `owner` = + org/member management.

## Existing endpoints (already implemented)

```
POST /auth/register {email, password, name}        → 201 {id, email, name} + cookies
POST /auth/login {email, password}                 → 200 {id, email, name} + cookies
POST /auth/refresh                                 → 200 {ok} (rotates cookies)
POST /auth/logout                                  → 200 {ok} (clears cookies)
GET  /auth/me                                      → {id, email, name}
GET  /orgs                                         → {data:[{id, name, slug, role}]}
POST /orgs {name, slug}                            → 201 org
GET  /orgs/:orgId · PATCH /orgs/:orgId {name}
GET  /orgs/:orgId/members                          → {data:[{userId, email, name, role, joinedAt}]}
POST /orgs/:orgId/members {email, role} · PATCH/DELETE /orgs/:orgId/members/:userId
GET/POST /orgs/:orgId/projects · GET/PATCH/DELETE /projects/:projectId
GET/POST /projects/:projectId/queues · GET/PATCH/DELETE /queues/:queueId
POST /queues/:queueId/pause · POST /queues/:queueId/resume     → queue
GET/POST /projects/:projectId/retry-policies · PATCH/DELETE /retry-policies/:policyId
```

Queue object: `{id, projectId, name, defaultPriority, concurrencyLimit, rateLimitPerMinute, retryPolicyId, jobTimeoutMs, isPaused, createdAt, updatedAt}`
Retry policy: `{id, projectId|null, name, strategy: fixed|linear|exponential, maxRetries, baseDelayMs, maxDelayMs, jitter}`

## Endpoints to implement (wave 2 backend) — frontend codes against these

### Jobs
```
POST /queues/:queueId/jobs            body: createJobSchema     → 201 job
POST /queues/:queueId/jobs/batch      body: createBatchSchema   → 201 {batchId, jobs: [job]}
POST /projects/:projectId/workflows   body: createWorkflowSchema → 201 {jobs: [job]} (DAG, single tx)
GET  /projects/:projectId/jobs        query: jobFilterSchema    → {data: [job], nextCursor}
GET  /jobs/:jobId                     → job + {executions: [execution], dependencies: [{id, type, status}], dependents: [{id, type, status}], queue: {id, name, projectId}, dlq?: {id, redrivenAsJobId}}
GET  /jobs/:jobId/executions          → {data: [execution]}
GET  /executions/:executionId/logs    query: cursorPageSchema   → {data: [log], nextCursor}
POST /jobs/:jobId/retry               → 200 job   (admin; failed/dead_letter/cancelled → fresh queued state on SAME job: status=queued, attempts stays, maxAttempts += policy.maxRetries? NO — simply re-queue with attempts reset to 0, delete DLQ row if any)
POST /jobs/:jobId/cancel              → 200 job   (admin; only queued/scheduled/waiting_deps)
```

Job object (all fields from `jobs` table, camelCase):
`{id, queueId, scheduleId, batchId, type, payload, priority, status, runAt, attempts, maxAttempts, idempotencyKey, lockedBy, leaseExpiresAt, lastError, result, createdAt, firstClaimedAt, completedAt}`

Execution: `{id, jobId, attempt, workerId, status: running|succeeded|failed|timed_out|lost, startedAt, finishedAt, durationMs, error, result}`
Log: `{id, executionId, level, message, context, createdAt}`

Idempotency: POST job with duplicate `idempotencyKey` for the same queue returns the EXISTING job with 200 (not 201).

### Schedules
```
GET/POST /queues/:queueId/schedules        body: createScheduleSchema → 201 schedule (validate cron with cron-parser; compute nextRunAt)
GET/PATCH/DELETE /schedules/:scheduleId    body: updateScheduleSchema
POST /schedules/:scheduleId/toggle         → schedule (flip isActive)
POST /schedules/:scheduleId/run-now      → 201 job (spawn immediately from template)
```
Schedule: `{id, queueId, name, cronExpression, timezone, jobTemplate, isActive, nextRunAt, lastEnqueuedAt, createdAt, updatedAt}`

### Workers
```
GET /projects/:projectId/workers      → {data: [worker & {runningJobs: number}]}   (workers whose queueIds overlap project queues OR queueIds = [] i.e. all)
GET /workers/:workerId                → worker + {heartbeats: last 20, runningJobs: [job]}
```
Worker: `{id, name, queueIds, maxConcurrency, status: online|draining|offline, startedAt, lastHeartbeatAt, stoppedAt}`

### DLQ
```
GET  /projects/:projectId/dlq         query: cursorPageSchema → {data: [dlqEntry & {jobType: string, queueName: string}], nextCursor}
POST /dlq/:dlqId/redrive              → 201 {job}  (creates FRESH job, links redrivenAsJobId)
POST /dlq/redrive-batch {ids: uuid[]} → {data: [{dlqId, jobId}]}
```
DLQ entry: `{id, jobId, queueId, payload, error, attempts, movedAt, redrivenAt, redrivenAsJobId}`

### Stats
```
GET /projects/:projectId/stats/overview →
{
  countsByStatus: { queued: n, running: n, ... },          // all statuses, project-wide
  queues: [{queueId, name, isPaused, depth: {queued, scheduled, claimed, running}}],
  throughput: [{minute: ISO, completed: n, failed: n}],    // last 60 minutes, gaps filled with 0
  successRate: number,                                      // 0..1 over last hour, null if no data
  avgDurationMs: number | null,                             // last hour
  activeWorkers: n,
  dlqCount: n
}
GET /queues/:queueId/stats →
{ depth: {queued, scheduled, claimed, running, completed, dead_letter, cancelled, waiting_deps, failed},
  throughput: [{minute, completed, failed}], avgDurationMs, successRate }
```

### WebSocket
```
GET /api/v1/ws?projectId=<uuid>   (cookie-authenticated upgrade; membership checked)
```
Server → client messages: JSON `WsEvent` from `@scheduler/contracts` (`job.changed`, `queue.changed`, `worker.changed`, `dlq.added`, `stats.tick`). No client → server messages needed.

## Core engine public API (packages/core) — what the API routes call

```ts
createJobs(db, queue, inputs: JobInput[], opts?: {batchId?}) → Job[]   // idempotency, deps → waiting_deps, delay → scheduled
createWorkflow(db, queue, workflowJobs) → Job[]                        // topological insert, single tx
retryJob(db, redis, jobId) → Job                                       // re-queue failed/dead_letter/cancelled, clears DLQ row
cancelJob(db, redis, jobId) → Job                                      // + transitively cancels dependents
redriveDlq(db, redis, dlqId) → { job }                                 // fresh job from snapshot
redriveDlqBatch(db, redis, ids) → [{dlqId, jobId}]
publishEvent(redis, projectId, event: WsEvent) → void
nextCronRun(expression, timezone, from?) → Date                        // wraps cron-parser (throws on bad expr)
```
