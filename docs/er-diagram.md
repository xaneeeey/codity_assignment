# ER Diagram

```mermaid
erDiagram
    users ||--o{ organization_members : "belongs to orgs"
    organizations ||--o{ organization_members : has
    organizations ||--o{ projects : owns
    projects ||--o{ queues : owns
    projects ||--o{ retry_policies : "owns (NULL = system default)"
    retry_policies ||--o{ queues : "referenced by (RESTRICT)"
    queues ||--o{ schedules : has
    queues ||--o{ jobs : holds
    schedules ||--o{ jobs : "spawns (SET NULL)"
    jobs ||--o{ job_executions : "1 row per attempt"
    jobs ||--o{ job_dependencies : "depends on"
    job_executions ||--o{ job_logs : produces
    jobs ||--o| dead_letter_jobs : "moved on permanent failure"
    workers ||--o{ job_executions : "ran (SET NULL)"
    workers ||--o{ worker_heartbeats : emits
    workers ||--o{ jobs : "holds lease (SET NULL)"

    users {
        uuid id PK
        text email UK "lowercased at API boundary"
        text password_hash "argon2id"
        text name
    }
    organizations {
        uuid id PK
        text name
        text slug UK
    }
    organization_members {
        uuid org_id PK,FK
        uuid user_id PK,FK
        org_role role "owner | admin | member"
    }
    projects {
        uuid id PK
        uuid org_id FK "CASCADE"
        text slug "UNIQUE(org_id, slug)"
    }
    retry_policies {
        uuid id PK
        uuid project_id FK "CASCADE; NULL = system default"
        retry_strategy strategy "fixed | linear | exponential"
        int max_retries
        int base_delay_ms
        int max_delay_ms
        bool jitter
    }
    queues {
        uuid id PK
        uuid project_id FK "CASCADE"
        text name "UNIQUE(project_id, name)"
        int default_priority
        int concurrency_limit "NULL = unlimited"
        int rate_limit_per_minute "NULL = none"
        uuid retry_policy_id FK "RESTRICT"
        int job_timeout_ms
        bool is_paused
    }
    schedules {
        uuid id PK
        uuid queue_id FK "CASCADE"
        text cron_expression
        text timezone
        jsonb job_template "spawns job rows each tick"
        timestamptz next_run_at "partial idx WHERE is_active"
        bool is_active
    }
    jobs {
        uuid id PK
        uuid queue_id FK "CASCADE"
        uuid schedule_id FK "SET NULL — cron provenance"
        uuid batch_id "batch grouping"
        text type "handler name"
        jsonb payload
        int priority "claim idx: (queue_id, priority DESC, created_at) WHERE queued"
        job_status status
        timestamptz run_at "partial idx WHERE scheduled"
        int attempts
        int max_attempts "snapshot from retry policy"
        text idempotency_key "UNIQUE(queue_id, key) WHERE NOT NULL"
        uuid locked_by FK "SET NULL"
        timestamptz lease_expires_at "partial idx WHERE claimed/running"
        jsonb last_error
        jsonb result
    }
    job_dependencies {
        uuid job_id PK,FK "CASCADE"
        uuid depends_on_job_id PK,FK "CASCADE; idx for reverse lookup"
    }
    job_executions {
        uuid id PK
        uuid job_id FK "CASCADE"
        int attempt "UNIQUE(job_id, attempt) — retry history"
        uuid worker_id FK "SET NULL"
        execution_status status "running|succeeded|failed|timed_out|lost"
        timestamptz started_at
        timestamptz finished_at
        int duration_ms
        jsonb error
        jsonb result
    }
    job_logs {
        bigserial id PK
        uuid execution_id FK "CASCADE"
        log_level level
        text message
        jsonb context
    }
    workers {
        uuid id PK
        text name "hostname-pid"
        uuid_arr queue_ids "empty = all queues"
        int max_concurrency
        worker_status status "online | draining | offline"
        timestamptz last_heartbeat_at
    }
    worker_heartbeats {
        bigserial id PK
        uuid worker_id FK "CASCADE"
        int running_jobs
        jsonb metrics "pruned after 24h"
    }
    dead_letter_jobs {
        uuid id PK
        uuid job_id FK,UK "CASCADE"
        uuid queue_id FK "CASCADE"
        jsonb payload "snapshot at death"
        jsonb error
        int attempts
        timestamptz redriven_at
        uuid redriven_as_job_id "redrive creates a FRESH job"
    }
```

## Job lifecycle

```mermaid
stateDiagram-v2
    [*] --> waiting_deps : created with unmet dependencies
    [*] --> scheduled : delayed (run_at) / retry backoff
    [*] --> queued : immediate
    waiting_deps --> queued : all dependencies completed
    waiting_deps --> cancelled : a dependency failed permanently
    scheduled --> queued : scheduler promotes at run_at
    queued --> claimed : worker claims (SKIP LOCKED, lease)
    claimed --> running : handler starts
    running --> completed : success
    running --> scheduled : failed, retries remain (backoff)
    running --> dead_letter : retries exhausted → DLQ row
    claimed --> scheduled : lease expired (worker lost)
    queued --> cancelled : user cancel
    scheduled --> cancelled : user cancel
```

## Design rationale (summary — full discussion in design-decisions.md)

- **Partial claim index** `(queue_id, priority DESC, created_at) WHERE status='queued'` keeps the hot index tiny regardless of total job history.
- **`max_attempts` snapshotted** onto the job at creation: editing a queue's retry policy never mutates in-flight jobs.
- **`job_executions.UNIQUE(job_id, attempt)`** makes duplicate execution recording structurally impossible — the property the concurrency tests assert.
- **DLQ is both a terminal status and a table**: status keeps lifecycle queries uniform; the table is the operational inbox with independent retention, and redrive spawns a fresh linked job instead of mutating history.
- **Schedules spawn jobs**: templates and instances are separate; every cron firing is a real, auditable job row.
- Worker FKs are `SET NULL` so job/execution history outlives worker processes; everything tenant-owned cascades down from organizations.
