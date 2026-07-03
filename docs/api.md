# API

Full endpoint-by-endpoint contract (source of truth for both backend and frontend agents) lives in [`api-contract.md`](./api-contract.md). This page covers conventions, auth, and a live-docs pointer.

## Base & conventions

- Base path: `/api/v1`.
- Bodies/queries are validated with Zod schemas from `@scheduler/contracts`; the same schemas generate the OpenAPI document (`fastify-type-provider-zod` + `@fastify/swagger`).
- **List responses:** `{ "data": [...], "nextCursor": string | null }` via cursor pagination (`?cursor=&limit=`, default limit 25, max 100). Non-paginated lists (e.g. org list) omit `nextCursor`.
- **Errors:** a consistent envelope —
  ```json
  { "error": { "code": "VALIDATION_ERROR", "message": "...", "details": [{ "path": "email", "message": "Invalid email" }] } }
  ```
  `code` is one of `VALIDATION_ERROR | UNAUTHORIZED | FORBIDDEN | NOT_FOUND | CONFLICT | RATE_LIMITED | INTERNAL`. `details` is only present for `VALIDATION_ERROR`.
- Timestamps: ISO 8601 strings. IDs: UUIDs.

## RBAC matrix

| Action | member | admin | owner |
|---|---|---|---|
| Read jobs/queues/schedules/workers/DLQ, view stats | ✓ | ✓ | ✓ |
| Create jobs, batches, workflows | ✓ | ✓ | ✓ |
| Configure queues/retry-policies/schedules | | ✓ | ✓ |
| Retry / cancel jobs | | ✓ | ✓ |
| Redrive DLQ (single/batch) | | ✓ | ✓ |
| Pause/resume queues | | ✓ | ✓ |
| Manage org members & roles | | | ✓ |
| Manage org settings | | | ✓ |

Enforced per-request by an RBAC guard plugin reading the caller's `organization_members.role` for the resource's owning org.

## Auth flow

1. `POST /auth/register` or `POST /auth/login` — on success, sets two httpOnly, `SameSite=Lax`, `Secure` cookies: `access_token` (15m TTL) and `refresh_token` (7d TTL, rotated on use). Response body carries only `{id, email, name}` — never the tokens.
2. Every request that reads state relies on the `access_token` cookie; the API validates and decodes it per-request, no session store lookup needed.
3. **Every mutating request (`POST`/`PATCH`/`DELETE`) must also send header `x-csrf: 1`.** This is a defense-in-depth CSRF check: cross-site requests forged via `<form>` or `<img>` cannot set custom headers, so they're rejected even where `SameSite=Lax` alone might allow a top-level navigation to carry cookies. See [`design-decisions.md`](./design-decisions.md#8-httponly-cookie-jwt--x-csrf-header-not-localstorage) for the full reasoning.
4. When `access_token` expires, the client calls `POST /auth/refresh`, which validates `refresh_token`, rotates both cookies, and returns `{ok}`. `POST /auth/logout` clears both cookies.
5. `GET /auth/me` returns the current user for session bootstrap on page load.

Passwords are hashed with Argon2id (`argon2` package) — never stored or logged in plaintext.

## Live API docs

Swagger UI is served by the running API at:

```
http://localhost:3001/docs
```

This is generated directly from the Zod route schemas, so it always reflects the deployed contract — prefer it over this file for exact request/response shapes once the API is running. It also supports cookie-authenticated "Try it out" for manual exploration.

## curl quickstart

Assumes `docker compose up -d && pnpm db:migrate && pnpm dev` is already running (API on `:3001`). Uses a cookie jar to persist the session across requests.

```bash
BASE=http://localhost:3001/api/v1
JAR=/tmp/codity-cookies.txt

# 1. Register (or use the seeded demo@codity.ai / password123 instead)
curl -sS -c "$JAR" -X POST "$BASE/auth/register" \
  -H 'Content-Type: application/json' \
  -d '{"email":"you@example.com","password":"correct-horse-battery-staple","name":"You"}'

# 2. Create an org
ORG=$(curl -sS -b "$JAR" -c "$JAR" -X POST "$BASE/orgs" \
  -H 'Content-Type: application/json' -H 'x-csrf: 1' \
  -d '{"name":"Acme","slug":"acme"}')
ORG_ID=$(echo "$ORG" | jq -r .id)

# 3. Create a project
PROJECT=$(curl -sS -b "$JAR" -c "$JAR" -X POST "$BASE/orgs/$ORG_ID/projects" \
  -H 'Content-Type: application/json' -H 'x-csrf: 1' \
  -d '{"name":"Main App","slug":"main-app"}')
PROJECT_ID=$(echo "$PROJECT" | jq -r .id)

# 4. Create a queue (retryPolicyId omitted → falls back to system default policy)
QUEUE=$(curl -sS -b "$JAR" -c "$JAR" -X POST "$BASE/projects/$PROJECT_ID/queues" \
  -H 'Content-Type: application/json' -H 'x-csrf: 1' \
  -d '{"name":"emails","defaultPriority":10,"concurrencyLimit":5,"jobTimeoutMs":30000}')
QUEUE_ID=$(echo "$QUEUE" | jq -r .id)

# 5. Create a job
JOB=$(curl -sS -b "$JAR" -c "$JAR" -X POST "$BASE/queues/$QUEUE_ID/jobs" \
  -H 'Content-Type: application/json' -H 'x-csrf: 1' \
  -d '{"type":"sleep","payload":{"ms":1500}}')
JOB_ID=$(echo "$JOB" | jq -r .id)

# 6. Poll status until a worker claims and completes it
watch -n1 "curl -sS -b $JAR $BASE/jobs/$JOB_ID | jq '{status, attempts}'"
```

Replace step 6 with a single `curl -sS -b "$JAR" "$BASE/jobs/$JOB_ID"` if you don't have `watch` installed.
