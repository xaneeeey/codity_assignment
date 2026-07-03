import { useState } from "react";
import { Link, useParams } from "react-router";
import type { JobStatus } from "@scheduler/contracts";
import { useCancelJob, useJob, useRetryJob } from "../api/jobs";
import { useQueue } from "../api/queues";
import { useRetryPolicies } from "../api/orgs";
import { useProjectId } from "../state/project";
import { useToast } from "../state/toast";
import { ConfirmDialog } from "../components/Modal";
import { JsonViewer } from "../components/JsonViewer";
import { BackoffCurve } from "../components/charts";
import { ErrorState, Skeleton, StatusBadge, errorMessage, statusColor } from "../components/ui";
import { backoffSchedule } from "../lib/backoff";
import { countdown, formatDateTime, formatDuration, jobDurationMs, shortId } from "../lib/format";
import { useNow } from "../hooks/useNow";
import type { JobDetail, JobLink } from "../lib/types";
import { JobExecutions } from "./JobExecutions";

const PIPELINE: readonly JobStatus[] = ["waiting_deps", "scheduled", "queued", "claimed", "running"];
const TERMINAL: readonly JobStatus[] = ["completed", "failed", "dead_letter", "cancelled"];

/** Lifecycle rail: where this job sits in the state machine. */
function StatusTimeline({ status }: { status: JobStatus }) {
  const isTerminal = TERMINAL.includes(status);
  const activeIdx = PIPELINE.indexOf(status);
  const stages: readonly JobStatus[] = [...PIPELINE, isTerminal ? status : "completed"];
  return (
    <div className="row row--wrap" style={{ gap: 0 }} role="img" aria-label={`Lifecycle position: ${status}`}>
      {stages.map((stage, i) => {
        const isCurrent = stage === status;
        const isPast = !isTerminal && activeIdx >= 0 && i < activeIdx;
        const isDone = isTerminal && i < stages.length - 1;
        const color = isCurrent ? statusColor(stage) : isPast || isDone ? "var(--ink-faint)" : "var(--line-strong)";
        return (
          <span key={stage} className="row" style={{ gap: 0 }}>
            {i > 0 && <span style={{ width: 22, height: 1, background: "var(--line-strong)" }} aria-hidden="true" />}
            <span className="row" style={{ gap: 5 }}>
              <span
                className="badge__dot"
                style={{ background: color, width: isCurrent ? 9 : 6, height: isCurrent ? 9 : 6 }}
                aria-hidden="true"
              />
              <span
                className="mono"
                style={{ fontSize: 11, color: isCurrent ? statusColor(stage) : "var(--ink-faint)", fontWeight: isCurrent ? 700 : 400 }}
              >
                {stage.replace(/_/g, " ")}
              </span>
            </span>
          </span>
        );
      })}
    </div>
  );
}

function DependencyList({ title, links }: { title: string; links: readonly JobLink[] }) {
  return (
    <div className="card" style={{ padding: 14, flex: 1, minWidth: 240 }}>
      <h3 style={{ fontSize: 12, textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--ink-muted)", marginBottom: 10 }}>
        {title}
      </h3>
      {links.length === 0 ? (
        <p className="faint" style={{ fontSize: 12.5 }}>None</p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {links.map((link) => (
            <Link key={link.id} to={`/jobs/${link.id}`} className="row row--between" style={{ gap: 8 }}>
              <span className="mono" style={{ color: "var(--signal)", fontSize: 12.5 }}>
                {shortId(link.id)} <span className="muted">{link.type}</span>
              </span>
              <StatusBadge status={link.status} />
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

/** Upstream → this → downstream, rendered as a simple flex DAG. */
function DependencyPanel({ job }: { job: JobDetail }) {
  if (job.dependencies.length === 0 && job.dependents.length === 0) return null;
  return (
    <section className="section">
      <h2>Dependencies</h2>
      <div className="row row--wrap" style={{ alignItems: "stretch", gap: 12 }}>
        <DependencyList title="Waits for (upstream)" links={job.dependencies} />
        <div className="row" style={{ padding: "0 4px" }} aria-hidden="true">
          <span style={{ color: "var(--ink-faint)", fontSize: 20 }}>→</span>
        </div>
        <div className="card" style={{ padding: 14, minWidth: 180, display: "grid", placeItems: "center" }}>
          <div style={{ textAlign: "center" }}>
            <div className="mono" style={{ fontSize: 12.5 }}>{shortId(job.id)}</div>
            <div style={{ marginTop: 6 }}><StatusBadge status={job.status} /></div>
          </div>
        </div>
        <div className="row" style={{ padding: "0 4px" }} aria-hidden="true">
          <span style={{ color: "var(--ink-faint)", fontSize: 20 }}>→</span>
        </div>
        <DependencyList title="Unblocks (downstream)" links={job.dependents} />
      </div>
    </section>
  );
}

function RetryScheduleCard({ job }: { job: JobDetail }) {
  const now = useNow();
  const queueQuery = useQueue(job.queueId);
  const policiesQuery = useRetryPolicies(job.queue.projectId);
  const policy = (policiesQuery.data?.data ?? []).find(
    (p) => p.id === queueQuery.data?.retryPolicyId,
  );
  if (job.status !== "scheduled" || job.attempts === 0) return null;
  return (
    <section className="section">
      <h2>Retry backoff</h2>
      <div className="card">
        <p className="muted" style={{ fontSize: 13, marginBottom: 10 }}>
          Attempt {job.attempts} failed — next run{" "}
          <strong className="mono" style={{ color: "var(--st-scheduled)" }}>{countdown(job.runAt, now)}</strong>
          {policy && <> under policy <strong>{policy.name}</strong> ({policy.strategy}{policy.jitter ? " + jitter" : ""})</>}
        </p>
        {policy && <BackoffCurve delays={backoffSchedule(policy)} />}
      </div>
    </section>
  );
}

export function JobDetailPage() {
  const { jobId } = useParams<{ jobId: string }>();
  const projectId = useProjectId();
  const jobQuery = useJob(jobId ?? "");
  const retry = useRetryJob(projectId);
  const cancel = useCancelJob(projectId);
  const { toast } = useToast();
  const [confirm, setConfirm] = useState<"retry" | "cancel" | null>(null);

  if (jobQuery.isLoading) return <Skeleton height={40} count={6} />;
  if (jobQuery.isError || !jobQuery.data) {
    return <ErrorState error={jobQuery.error} retry={() => void jobQuery.refetch()} />;
  }

  const job = jobQuery.data;
  const canRetry = ["failed", "dead_letter", "cancelled"].includes(job.status);
  const canCancel = ["queued", "scheduled", "waiting_deps"].includes(job.status);

  const runAction = (action: "retry" | "cancel") => {
    const mutation = action === "retry" ? retry : cancel;
    mutation.mutate(job.id, {
      onSuccess: () => toast(action === "retry" ? "Job re-queued" : "Job cancelled", "success"),
      onError: (err) => toast(errorMessage(err), "error"),
    });
    setConfirm(null);
  };

  return (
    <>
      <div className="page-head">
        <div>
          <p className="sub" style={{ marginBottom: 2 }}>
            <Link to="/jobs" style={{ color: "var(--ink-faint)" }}>Jobs</Link> /
          </p>
          <h1 className="mono" style={{ fontSize: 18 }}>
            {job.type} <span className="muted">· {shortId(job.id)}</span>
          </h1>
          <div style={{ marginTop: 10 }}>
            <StatusTimeline status={job.status} />
          </div>
        </div>
        <div className="row">
          {canRetry && (
            <button type="button" className="btn btn--primary" onClick={() => setConfirm("retry")}>
              Retry job
            </button>
          )}
          {canCancel && (
            <button type="button" className="btn btn--danger" onClick={() => setConfirm("cancel")}>
              Cancel job
            </button>
          )}
        </div>
      </div>

      {job.dlq && (
        <div className="auth-error" role="note" style={{ borderColor: "var(--st-dead_letter)" }}>
          This job is in the dead-letter queue.
          {job.dlq.redrivenAsJobId && (
            <>
              {" "}Redriven as{" "}
              <Link to={`/jobs/${job.dlq.redrivenAsJobId}`} className="mono" style={{ color: "var(--signal)" }}>
                {shortId(job.dlq.redrivenAsJobId)}
              </Link>
              .
            </>
          )}
        </div>
      )}

      <div className="card" style={{ marginTop: 8 }}>
        <dl className="kv">
          <dt>Queue</dt>
          <dd>
            <Link to={`/queues/${job.queue.id}`} style={{ color: "var(--signal)" }}>{job.queue.name}</Link>
          </dd>
          <dt>Attempts</dt>
          <dd>{job.attempts}/{job.maxAttempts}</dd>
          <dt>Priority</dt>
          <dd>{job.priority}</dd>
          <dt>Created</dt>
          <dd>{formatDateTime(job.createdAt)}</dd>
          <dt>Run at</dt>
          <dd>{formatDateTime(job.runAt)}</dd>
          <dt>First claimed</dt>
          <dd>{formatDateTime(job.firstClaimedAt)}</dd>
          <dt>Completed</dt>
          <dd>{formatDateTime(job.completedAt)}</dd>
          <dt>Duration</dt>
          <dd>{formatDuration(jobDurationMs(job))}</dd>
          {job.idempotencyKey && (
            <>
              <dt>Idempotency</dt>
              <dd>{job.idempotencyKey}</dd>
            </>
          )}
          {job.lockedBy && (
            <>
              <dt>Locked by</dt>
              <dd>{shortId(job.lockedBy)}</dd>
            </>
          )}
        </dl>
      </div>

      <section className="section">
        <h2>Data</h2>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <JsonViewer label="Payload" value={job.payload} defaultOpen />
          <JsonViewer label="Result" value={job.result} />
          {job.lastError != null ? <JsonViewer label="Last error" value={job.lastError} defaultOpen /> : null}
        </div>
      </section>

      <RetryScheduleCard job={job} />
      <DependencyPanel job={job} />

      <section className="section">
        <h2>Executions</h2>
        <JobExecutions executions={job.executions} />
      </section>

      {confirm && (
        <ConfirmDialog
          title={confirm === "retry" ? "Retry this job" : "Cancel this job"}
          body={
            confirm === "retry"
              ? "The job is re-queued from scratch: attempts reset to zero and any dead-letter entry is removed."
              : "The job will not run. Jobs depending on it are cancelled as well."
          }
          confirmLabel={confirm === "retry" ? "Retry" : "Cancel job"}
          isDanger={confirm === "cancel"}
          isPending={retry.isPending || cancel.isPending}
          onConfirm={() => runAction(confirm)}
          onCancel={() => setConfirm(null)}
        />
      )}
    </>
  );
}
