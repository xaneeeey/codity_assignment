import { and, eq, inArray } from "drizzle-orm";
import { schema, type Db } from "@scheduler/db";
import type { JobInput } from "@scheduler/contracts";
import { CoreError } from "./errors.js";
import type { Job, NewJob, Queue, RetryPolicy, Tx } from "./types.js";

const { jobs, jobDependencies, queues, retryPolicies } = schema;

export interface CreateJobsOptions {
  batchId?: string;
}

/** One node of a workflow DAG (already validated by `createWorkflowSchema`). */
export interface WorkflowJobInput {
  key: string;
  type: string;
  payload: Record<string, unknown>;
  priority?: number;
  maxAttempts?: number;
  dependsOnKeys: string[];
}

export async function getQueueRetryPolicy(
  dbOrTx: Db | Tx,
  queue: Queue,
): Promise<RetryPolicy> {
  const [policy] = await dbOrTx
    .select()
    .from(retryPolicies)
    .where(eq(retryPolicies.id, queue.retryPolicyId));
  if (!policy) {
    throw new CoreError("NOT_FOUND", `Retry policy ${queue.retryPolicyId} not found`);
  }
  return policy;
}

function resolveRunAt(input: JobInput, now: Date): Date | null {
  if (input.runAt) return input.runAt;
  if (input.delayMs) return new Date(now.getTime() + input.delayMs);
  return null;
}

function buildJobRow(args: {
  queue: Queue;
  policy: RetryPolicy;
  input: JobInput;
  status: NewJob["status"];
  runAt: Date | null;
  batchId: string | null;
}): NewJob {
  const { queue, policy, input, status, runAt, batchId } = args;
  return {
    queueId: queue.id,
    type: input.type,
    payload: input.payload,
    priority: input.priority ?? queue.defaultPriority,
    status,
    runAt,
    maxAttempts: input.maxAttempts ?? policy.maxRetries + 1,
    idempotencyKey: input.idempotencyKey ?? null,
    batchId,
  };
}

/**
 * Validates dependency job IDs: they must exist and live in a queue of the
 * SAME project as the target queue. Returns the number of deps that are not
 * yet completed (0 means the new job can start immediately).
 */
async function validateDependencies(
  tx: Tx,
  queue: Queue,
  dependsOn: string[],
): Promise<{ pendingCount: number }> {
  const rows = await tx
    .select({ id: jobs.id, status: jobs.status })
    .from(jobs)
    .innerJoin(queues, eq(jobs.queueId, queues.id))
    .where(and(inArray(jobs.id, dependsOn), eq(queues.projectId, queue.projectId)));
  if (rows.length !== new Set(dependsOn).size) {
    throw new CoreError(
      "VALIDATION_ERROR",
      "dependsOn references jobs that do not exist or belong to another project",
    );
  }
  const pendingCount = rows.filter((r) => r.status !== "completed").length;
  return { pendingCount };
}

async function insertOneJob(
  tx: Tx,
  queue: Queue,
  policy: RetryPolicy,
  input: JobInput,
  batchId: string | null,
  now: Date,
): Promise<{ job: Job; created: boolean }> {
  const dependsOn = [...new Set(input.dependsOn)];
  const runAt = resolveRunAt(input, now);

  let status: NewJob["status"] = runAt ? "scheduled" : "queued";
  if (dependsOn.length > 0) {
    const { pendingCount } = await validateDependencies(tx, queue, dependsOn);
    if (pendingCount > 0) status = "waiting_deps";
  }

  const row = buildJobRow({ queue, policy, input, status, runAt, batchId });

  if (input.idempotencyKey) {
    const inserted = await tx.insert(jobs).values(row).onConflictDoNothing().returning();
    const insertedJob = inserted[0];
    if (!insertedJob) {
      const [existing] = await tx
        .select()
        .from(jobs)
        .where(
          and(eq(jobs.queueId, queue.id), eq(jobs.idempotencyKey, input.idempotencyKey)),
        );
      if (!existing) {
        throw new CoreError("CONFLICT", "Idempotency conflict but existing job vanished");
      }
      return { job: existing, created: false };
    }
    await insertDependencyRows(tx, insertedJob.id, dependsOn);
    return { job: insertedJob, created: true };
  }

  const [job] = await tx.insert(jobs).values(row).returning();
  if (!job) throw new CoreError("CONFLICT", "Job insert returned no row");
  await insertDependencyRows(tx, job.id, dependsOn);
  return { job, created: true };
}

async function insertDependencyRows(
  tx: Tx,
  jobId: string,
  dependsOn: string[],
): Promise<void> {
  if (dependsOn.length === 0) return;
  await tx
    .insert(jobDependencies)
    .values(dependsOn.map((dependsOnJobId) => ({ jobId, dependsOnJobId })));
}

/**
 * Creates one job; returns whether a new row was created or an existing job
 * was found via its idempotency key (drives the 200-vs-201 route decision).
 */
export async function createJob(
  db: Db,
  queue: Queue,
  input: JobInput,
): Promise<{ job: Job; created: boolean }> {
  const now = new Date();
  return db.transaction(async (tx) => {
    const policy = await getQueueRetryPolicy(tx, queue);
    return insertOneJob(tx, queue, policy, input, null, now);
  });
}

/**
 * Creates a batch of jobs in a single transaction. Inputs with duplicate
 * idempotency keys resolve to the existing job (still returned in order).
 */
export async function createJobs(
  db: Db,
  queue: Queue,
  inputs: JobInput[],
  opts?: CreateJobsOptions,
): Promise<Job[]> {
  const now = new Date();
  const batchId = opts?.batchId ?? null;
  return db.transaction(async (tx) => {
    const policy = await getQueueRetryPolicy(tx, queue);
    const results: Job[] = [];
    for (const input of inputs) {
      const { job } = await insertOneJob(tx, queue, policy, input, batchId, now);
      results.push(job);
    }
    return results;
  });
}

/** Kahn topological sort; throws VALIDATION_ERROR on a dependency cycle. */
function topoSort(workflowJobs: WorkflowJobInput[]): WorkflowJobInput[] {
  const byKey = new Map(workflowJobs.map((j) => [j.key, j]));
  const inDegree = new Map(workflowJobs.map((j) => [j.key, j.dependsOnKeys.length]));
  const dependents = new Map<string, string[]>();
  for (const job of workflowJobs) {
    for (const dep of job.dependsOnKeys) {
      dependents.set(dep, [...(dependents.get(dep) ?? []), job.key]);
    }
  }
  const ready = workflowJobs.filter((j) => j.dependsOnKeys.length === 0).map((j) => j.key);
  const ordered: WorkflowJobInput[] = [];
  while (ready.length > 0) {
    const key = ready.shift();
    if (key === undefined) break;
    const job = byKey.get(key);
    if (!job) continue;
    ordered.push(job);
    for (const dependent of dependents.get(key) ?? []) {
      const remaining = (inDegree.get(dependent) ?? 0) - 1;
      inDegree.set(dependent, remaining);
      if (remaining === 0) ready.push(dependent);
    }
  }
  if (ordered.length !== workflowJobs.length) {
    throw new CoreError("VALIDATION_ERROR", "Workflow contains a dependency cycle");
  }
  return ordered;
}

/**
 * Inserts a whole DAG in one transaction: dependency-free jobs become
 * `queued`, dependent jobs `waiting_deps`. Returns jobs in input order.
 */
export async function createWorkflow(
  db: Db,
  queue: Queue,
  workflowJobs: WorkflowJobInput[],
): Promise<Job[]> {
  const ordered = topoSort(workflowJobs);
  return db.transaction(async (tx) => {
    const policy = await getQueueRetryPolicy(tx, queue);
    const idByKey = new Map<string, string>();
    const insertedByKey = new Map<string, Job>();

    for (const wfJob of ordered) {
      const hasDeps = wfJob.dependsOnKeys.length > 0;
      const row: NewJob = {
        queueId: queue.id,
        type: wfJob.type,
        payload: wfJob.payload,
        priority: wfJob.priority ?? queue.defaultPriority,
        status: hasDeps ? "waiting_deps" : "queued",
        maxAttempts: wfJob.maxAttempts ?? policy.maxRetries + 1,
      };
      const [job] = await tx.insert(jobs).values(row).returning();
      if (!job) throw new CoreError("CONFLICT", "Workflow job insert returned no row");
      idByKey.set(wfJob.key, job.id);
      insertedByKey.set(wfJob.key, job);

      if (hasDeps) {
        const depIds = wfJob.dependsOnKeys.map((k) => {
          const id = idByKey.get(k);
          if (!id) {
            throw new CoreError("VALIDATION_ERROR", `Unknown workflow key "${k}"`);
          }
          return id;
        });
        await insertDependencyRows(tx, job.id, depIds);
      }
    }

    return workflowJobs.map((wfJob) => {
      const job = insertedByKey.get(wfJob.key);
      if (!job) throw new CoreError("CONFLICT", "Workflow job missing after insert");
      return job;
    });
  });
}
