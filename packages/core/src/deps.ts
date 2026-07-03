import { and, eq, inArray, sql } from "drizzle-orm";
import { schema } from "@scheduler/db";
import type { Db } from "@scheduler/db";
import { CoreError } from "./errors.js";
import type { Job, JobLogRow, Tx } from "./types.js";

const { jobs, jobDependencies, jobLogs, jobExecutions, queues } = schema;

/** Resolves the owning project of a queue (for event routing). */
export async function getProjectIdForQueue(
  dbOrTx: Db | Tx,
  queueId: string,
): Promise<string> {
  const [row] = await dbOrTx
    .select({ projectId: queues.projectId })
    .from(queues)
    .where(eq(queues.id, queueId));
  if (!row) throw new CoreError("NOT_FOUND", `Queue ${queueId} not found`);
  return row.projectId;
}

/** Flushes buffered handler logs into `job_logs` inside the closing tx. */
export async function insertJobLogs(
  tx: Tx,
  executionId: string,
  logs: JobLogRow[],
): Promise<void> {
  if (logs.length === 0) return;
  await tx.insert(jobLogs).values(
    logs.map((log) => ({
      executionId,
      level: log.level,
      message: log.message,
      context: log.context ?? null,
    })),
  );
}

/** Closes an execution row with a terminal status and computed duration. */
export async function closeExecution(
  tx: Tx,
  executionId: string,
  status: "succeeded" | "failed" | "timed_out" | "lost",
  outcome: { error?: unknown; result?: unknown },
): Promise<void> {
  await tx
    .update(jobExecutions)
    .set({
      status,
      finishedAt: sql`now()`,
      durationMs: sql`GREATEST(0, EXTRACT(EPOCH FROM (now() - ${jobExecutions.startedAt})) * 1000)::int`,
      error: outcome.error ?? null,
      result: outcome.result ?? null,
    })
    .where(eq(jobExecutions.id, executionId));
}

/**
 * After a job completes: promote each `waiting_deps` dependent whose
 * dependencies are ALL completed. Remaining-dependency rows are locked
 * (FOR UPDATE, ordered by id) so concurrent completions serialize instead
 * of both missing the promotion.
 */
export async function promoteDependents(tx: Tx, completedJobId: string): Promise<Job[]> {
  const dependents = await tx
    .select({ jobId: jobDependencies.jobId })
    .from(jobDependencies)
    .where(eq(jobDependencies.dependsOnJobId, completedJobId));

  const promoted: Job[] = [];
  for (const { jobId } of dependents) {
    const remaining = await tx.execute(
      sql`SELECT j.id FROM jobs j
          JOIN job_dependencies d ON d.depends_on_job_id = j.id
          WHERE d.job_id = ${jobId} AND j.status <> 'completed'
          ORDER BY j.id
          FOR UPDATE OF j`,
    );
    if ([...remaining].length > 0) continue;

    const [job] = await tx
      .update(jobs)
      .set({ status: "queued" })
      .where(and(eq(jobs.id, jobId), eq(jobs.status, "waiting_deps")))
      .returning();
    if (job) promoted.push(job);
  }
  return promoted;
}

export interface DependencyFailedError {
  code: "DEPENDENCY_FAILED";
  dependencyId: string;
  [key: string]: unknown;
}

/**
 * Transitively cancels every `waiting_deps` job reachable from `rootJobId`
 * through the dependency graph (used when a job dead-letters or is cancelled).
 */
export async function cancelDependents(tx: Tx, rootJobId: string): Promise<Job[]> {
  const reachable = await tx.execute(
    sql`WITH RECURSIVE dependents AS (
          SELECT job_id FROM job_dependencies WHERE depends_on_job_id = ${rootJobId}
          UNION
          SELECT d.job_id FROM job_dependencies d
          JOIN dependents dd ON d.depends_on_job_id = dd.job_id
        )
        SELECT job_id FROM dependents`,
  );
  const ids = [...reachable].flatMap((row) => {
    const id = (row as Record<string, unknown>)["job_id"];
    return typeof id === "string" ? [id] : [];
  });
  if (ids.length === 0) return [];

  const lastError: DependencyFailedError = {
    code: "DEPENDENCY_FAILED",
    dependencyId: rootJobId,
  };
  return tx
    .update(jobs)
    .set({ status: "cancelled", lastError })
    .where(and(inArray(jobs.id, ids), eq(jobs.status, "waiting_deps")))
    .returning();
}
