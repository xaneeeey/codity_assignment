import { Link, useNavigate } from "react-router";
import { JOB_STATUSES } from "@scheduler/contracts";
import type { JobStatus } from "@scheduler/contracts";
import { useStatsOverview } from "../api/stats";
import { useJobsList } from "../api/jobs";
import { useProjectId } from "../state/project";
import { ThroughputChart } from "../components/charts";
import { CardSkeleton, EmptyState, ErrorState, StatusBadge, statusColor } from "../components/ui";
import { errorSummary, formatCount, formatDuration, formatPercent, shortId, timeAgo } from "../lib/format";
import { useNow } from "../hooks/useNow";
import type { StatsOverview } from "../lib/types";

function StatusCards({ counts }: { counts: StatsOverview["countsByStatus"] }) {
  const navigate = useNavigate();
  return (
    <div className="grid-cards">
      {JOB_STATUSES.map((status: JobStatus) => (
        <button
          key={status}
          type="button"
          className="card card--clickable stat-card"
          onClick={() => navigate(`/jobs?status=${status}`)}
          aria-label={`View ${status.replace(/_/g, " ")} jobs`}
        >
          <span className="stat-card__label">
            <span
              className="badge__dot"
              style={{ background: statusColor(status) }}
              aria-hidden="true"
            />
            {status.replace(/_/g, " ")}
          </span>
          <div className="stat-card__value">{formatCount(counts[status] ?? 0)}</div>
        </button>
      ))}
    </div>
  );
}

function QueueDepthCards({ queues }: { queues: StatsOverview["queues"] }) {
  const navigate = useNavigate();
  if (queues.length === 0) {
    return (
      <EmptyState
        title="No queues yet"
        body="Create a queue to start accepting jobs."
        action={
          <Link className="btn btn--primary btn--sm" to="/queues">
            Go to queues
          </Link>
        }
      />
    );
  }
  return (
    <div className="grid-cards">
      {queues.map((q) => {
        const total = q.depth.queued + q.depth.scheduled + q.depth.claimed + q.depth.running;
        return (
          <button
            key={q.queueId}
            type="button"
            className="card card--clickable stat-card"
            onClick={() => navigate(`/queues/${q.queueId}`)}
            aria-label={`Open queue ${q.name}`}
          >
            <span className="stat-card__label">
              <span className="mono">{q.name}</span>
              {q.isPaused && (
                <span className="badge" style={{ "--badge-color": "var(--warn)" } as React.CSSProperties}>
                  paused
                </span>
              )}
            </span>
            <div className="stat-card__value">{formatCount(total)}</div>
            <div className="stat-card__hint">
              {q.depth.queued} queued · {q.depth.running} running · {q.depth.scheduled} scheduled
            </div>
          </button>
        );
      })}
    </div>
  );
}

function RecentFailures({ projectId }: { projectId: string }) {
  const now = useNow(5000);
  const failed = useJobsList(projectId, { status: "failed", limit: 5 });
  const dead = useJobsList(projectId, { status: "dead_letter", limit: 5 });
  const jobs = [...(failed.data?.data ?? []), ...(dead.data?.data ?? [])]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 8);

  if (failed.isLoading || dead.isLoading) return <CardSkeleton count={2} />;
  if (jobs.length === 0) {
    return (
      <EmptyState title="No recent failures" body="Every job in this project is behaving. Nice." />
    );
  }
  return (
    <div className="table-wrap">
      <table className="data">
        <thead>
          <tr>
            <th>Job</th>
            <th>Type</th>
            <th>Status</th>
            <th>Error</th>
            <th>When</th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((job) => (
            <tr key={job.id}>
              <td>
                <Link to={`/jobs/${job.id}`} className="mono" style={{ color: "var(--signal)" }}>
                  {shortId(job.id)}
                </Link>
              </td>
              <td className="mono">{job.type}</td>
              <td>
                <StatusBadge status={job.status} />
              </td>
              <td className="muted" style={{ maxWidth: 340, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {errorSummary(job.lastError)}
              </td>
              <td className="muted mono">{timeAgo(job.completedAt ?? job.createdAt, now)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function OverviewPage() {
  const projectId = useProjectId();
  const stats = useStatsOverview(projectId);

  if (stats.isLoading) {
    return (
      <>
        <div className="page-head">
          <h1>Overview</h1>
        </div>
        <CardSkeleton count={6} />
      </>
    );
  }
  if (stats.isError || !stats.data) {
    return <ErrorState error={stats.error} retry={() => void stats.refetch()} />;
  }

  const data = stats.data;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Overview</h1>
          <p className="sub">Live picture of this project's scheduling system.</p>
        </div>
        <div className="row">
          <span className="chip">
            success 1h <strong className="mono">{formatPercent(data.successRate)}</strong>
          </span>
          <span className="chip">
            avg duration <strong className="mono">{formatDuration(data.avgDurationMs)}</strong>
          </span>
          <span className="chip">
            workers <strong className="mono">{data.activeWorkers}</strong>
          </span>
          <Link
            to="/dlq"
            className={`chip${data.dlqCount > 0 ? " chip--on" : ""}`}
            aria-label={`Dead letter queue, ${data.dlqCount} entries`}
          >
            DLQ <strong className="mono">{data.dlqCount}</strong>
          </Link>
        </div>
      </div>

      <section className="section" style={{ marginTop: 0 }}>
        <h2>Throughput — last hour</h2>
        <div className="card">
          {data.throughput.length === 0 ? (
            <EmptyState title="No activity yet" body="Once jobs run, per-minute throughput lands here." />
          ) : (
            <ThroughputChart data={data.throughput} />
          )}
        </div>
      </section>

      <section className="section">
        <h2>Jobs by status</h2>
        <StatusCards counts={data.countsByStatus} />
      </section>

      <section className="section">
        <h2>Queue depth</h2>
        <QueueDepthCards queues={data.queues} />
      </section>

      <section className="section">
        <h2>Recent failures</h2>
        <RecentFailures projectId={projectId} />
      </section>
    </>
  );
}
