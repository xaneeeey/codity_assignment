import { useState } from "react";
import { Link, useParams } from "react-router";
import { usePauseResumeQueue, useQueue, useQueueStats } from "../api/queues";
import { useJobsList } from "../api/jobs";
import { useProjectId } from "../state/project";
import { useToast } from "../state/toast";
import { ThroughputChart } from "../components/charts";
import { JobsTable } from "../components/JobsTable";
import { EmptyState, ErrorState, Skeleton, Toggle, errorMessage } from "../components/ui";
import { formatDuration, formatPercent } from "../lib/format";
import { QueueConfigForm } from "./QueueConfigForm";
import { CreateJobModal } from "./CreateJobModal";
import { DepthRail } from "./QueuesPage";

export function QueueDetailPage() {
  const { queueId } = useParams<{ queueId: string }>();
  const projectId = useProjectId();
  const queueQuery = useQueue(queueId ?? "");
  const statsQuery = useQueueStats(queueId ?? "");
  const jobsQuery = useJobsList(projectId, { queueId: queueId ?? "", limit: 25 });
  const pauseResume = usePauseResumeQueue(projectId);
  const { toast } = useToast();
  const [isCreateOpen, setIsCreateOpen] = useState(false);

  if (queueQuery.isLoading) {
    return <Skeleton height={40} count={5} />;
  }
  if (queueQuery.isError || !queueQuery.data) {
    return <ErrorState error={queueQuery.error} retry={() => void queueQuery.refetch()} />;
  }

  const queue = queueQuery.data;
  const stats = statsQuery.data;
  const depth = stats?.depth;
  const jobs = jobsQuery.data?.data ?? [];

  return (
    <>
      <div className="page-head">
        <div>
          <p className="sub" style={{ marginBottom: 2 }}>
            <Link to="/queues" style={{ color: "var(--ink-faint)" }}>Queues</Link> /
          </p>
          <h1 className="mono">{queue.name}</h1>
        </div>
        <div className="row">
          <div className="row" style={{ gap: 8 }}>
            <Toggle
              checked={!queue.isPaused}
              disabled={pauseResume.isPending}
              label={queue.isPaused ? "Resume queue" : "Pause queue"}
              onChange={(active) =>
                pauseResume.mutate(
                  { queueId: queue.id, pause: !active },
                  {
                    onSuccess: () => toast(active ? "Queue resumed" : "Queue paused", "success"),
                    onError: (err) => toast(errorMessage(err), "error"),
                  },
                )
              }
            />
            <span style={{ fontSize: 12, color: queue.isPaused ? "var(--warn)" : "var(--ink-muted)" }}>
              {queue.isPaused ? "paused" : "active"}
            </span>
          </div>
          <button type="button" className="btn btn--primary" onClick={() => setIsCreateOpen(true)}>
            Create job
          </button>
        </div>
      </div>

      <div className="row row--wrap" style={{ gap: 10, marginBottom: 20 }}>
        <span className="chip">
          success 1h <strong className="mono">{formatPercent(stats?.successRate)}</strong>
        </span>
        <span className="chip">
          avg duration <strong className="mono">{formatDuration(stats?.avgDurationMs)}</strong>
        </span>
        {depth && (
          <DepthRail
            depth={{
              queued: depth.queued ?? 0,
              scheduled: depth.scheduled ?? 0,
              claimed: depth.claimed ?? 0,
              running: depth.running ?? 0,
            }}
          />
        )}
      </div>

      <section className="section" style={{ marginTop: 0 }}>
        <h2>Throughput — last hour</h2>
        <div className="card">
          {stats && stats.throughput.length > 0 ? (
            <ThroughputChart data={stats.throughput} height={180} />
          ) : (
            <EmptyState title="No throughput yet" body="Per-minute completed and failed counts appear once jobs run here." />
          )}
        </div>
      </section>

      <section className="section">
        <h2>Configuration</h2>
        <QueueConfigForm queue={queue} projectId={projectId} />
      </section>

      <section className="section">
        <h2>Jobs in this queue</h2>
        {jobsQuery.isLoading ? (
          <Skeleton height={40} count={4} />
        ) : jobs.length === 0 ? (
          <EmptyState
            title="No jobs yet"
            body="Create the first job in this queue to see it flow through the lifecycle."
            action={
              <button type="button" className="btn btn--primary btn--sm" onClick={() => setIsCreateOpen(true)}>
                Create job
              </button>
            }
          />
        ) : (
          <>
            <JobsTable jobs={jobs} />
            <p className="faint" style={{ fontSize: 12, marginTop: 8 }}>
              Showing the latest {jobs.length} —{" "}
              <Link to={`/jobs?queueId=${queue.id}`} style={{ color: "var(--signal)" }}>
                open in explorer
              </Link>{" "}
              for filters and paging.
            </p>
          </>
        )}
      </section>

      {isCreateOpen && (
        <CreateJobModal
          queueId={queue.id}
          queueName={queue.name}
          projectId={projectId}
          onClose={() => setIsCreateOpen(false)}
        />
      )}
    </>
  );
}
