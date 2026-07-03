/** Central query-key factories so WS invalidation and hooks agree. */

export const keys = {
  me: ["me"] as const,
  orgs: ["orgs"] as const,
  members: (orgId: string) => ["orgs", orgId, "members"] as const,
  projects: (orgId: string) => ["orgs", orgId, "projects"] as const,
  queues: (projectId: string) => ["projects", projectId, "queues"] as const,
  queue: (queueId: string) => ["queues", queueId] as const,
  queueStats: (queueId: string) => ["queues", queueId, "stats"] as const,
  retryPolicies: (projectId: string) => ["projects", projectId, "retry-policies"] as const,
  jobs: (projectId: string, filter: Record<string, unknown>) =>
    ["projects", projectId, "jobs", filter] as const,
  jobsRoot: (projectId: string) => ["projects", projectId, "jobs"] as const,
  job: (jobId: string) => ["jobs", jobId] as const,
  executionLogs: (executionId: string) => ["executions", executionId, "logs"] as const,
  schedules: (queueId: string) => ["queues", queueId, "schedules"] as const,
  allSchedules: (projectId: string) => ["projects", projectId, "schedules"] as const,
  workers: (projectId: string) => ["projects", projectId, "workers"] as const,
  worker: (workerId: string) => ["workers", workerId] as const,
  dlq: (projectId: string) => ["projects", projectId, "dlq"] as const,
  statsOverview: (projectId: string) => ["projects", projectId, "stats"] as const,
};
