import { useNavigate } from "react-router";
import { usePauseResumeQueue, useQueues } from "../api/queues";
import { useStatsOverview } from "../api/stats";
import { useProjectId } from "../state/project";
import { useToast } from "../state/toast";
import { EmptyState, ErrorState, Skeleton, Toggle, errorMessage } from "../components/ui";
import { formatDuration } from "../lib/format";
import type { Queue, QueueDepth } from "../lib/types";

const DEPTH_SEGMENTS = [
  { key: "queued", color: "var(--st-queued)", label: "queued" },
  { key: "running", color: "var(--st-running)", label: "running" },
  { key: "scheduled", color: "var(--st-scheduled)", label: "scheduled" },
] as const;

export function DepthRail({ depth }: { depth: QueueDepth | undefined }) {
  const total = depth ? depth.queued + depth.running + depth.scheduled : 0;
  return (
    <div className="row" style={{ gap: 8 }}>
      <div className="rail" role="img" aria-label={depth ? `${depth.queued} queued, ${depth.running} running, ${depth.scheduled} scheduled` : "no data"}>
        {depth && total > 0 ? (
          DEPTH_SEGMENTS.map((seg) =>
            depth[seg.key] > 0 ? (
              <span
                key={seg.key}
                className="rail__seg"
                style={{ width: `${(depth[seg.key] / total) * 100}%`, background: seg.color }}
              />
            ) : null,
          )
        ) : (
          <span className="rail__seg" style={{ width: "100%", background: "transparent" }} />
        )}
      </div>
      <span className="mono muted" style={{ fontSize: 12 }}>{total}</span>
    </div>
  );
}

function QueueRow({
  queue,
  depth,
  onToggle,
  isToggling,
}: {
  queue: Queue;
  depth: QueueDepth | undefined;
  onToggle: (pause: boolean) => void;
  isToggling: boolean;
}) {
  const navigate = useNavigate();
  return (
    <tr
      className="row--link"
      onClick={() => navigate(`/queues/${queue.id}`)}
      onKeyDown={(e) => {
        if (e.key === "Enter") navigate(`/queues/${queue.id}`);
      }}
      tabIndex={0}
    >
      <td className="mono" style={{ fontWeight: 600 }}>{queue.name}</td>
      <td><DepthRail depth={depth} /></td>
      <td>
        <div className="row row--wrap" style={{ gap: 6 }}>
          <span className="chip">
            concurrency {queue.concurrencyLimit === null ? "∞" : queue.concurrencyLimit}
          </span>
          <span className="chip">
            rate {queue.rateLimitPerMinute === null ? "∞" : `${queue.rateLimitPerMinute}/min`}
          </span>
          <span className="chip">timeout {formatDuration(queue.jobTimeoutMs)}</span>
        </div>
      </td>
      <td onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <div className="row" style={{ gap: 8 }}>
          <Toggle
            checked={!queue.isPaused}
            disabled={isToggling}
            label={queue.isPaused ? `Resume queue ${queue.name}` : `Pause queue ${queue.name}`}
            onChange={(active) => onToggle(!active)}
          />
          <span className={queue.isPaused ? "muted" : ""} style={{ fontSize: 12, color: queue.isPaused ? "var(--warn)" : undefined }}>
            {queue.isPaused ? "paused" : "active"}
          </span>
        </div>
      </td>
    </tr>
  );
}

export function QueuesPage() {
  const projectId = useProjectId();
  const queuesQuery = useQueues(projectId);
  const stats = useStatsOverview(projectId);
  const pauseResume = usePauseResumeQueue(projectId);
  const { toast } = useToast();

  if (queuesQuery.isLoading) {
    return (
      <>
        <div className="page-head"><h1>Queues</h1></div>
        <Skeleton height={46} count={4} />
      </>
    );
  }
  if (queuesQuery.isError) {
    return <ErrorState error={queuesQuery.error} retry={() => void queuesQuery.refetch()} />;
  }

  const queues = queuesQuery.data?.data ?? [];
  const depthByQueue = new Map(stats.data?.queues.map((q) => [q.queueId, q.depth]) ?? []);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Queues</h1>
          <p className="sub">Depth, limits and pause state for every queue in this project.</p>
        </div>
      </div>

      {queues.length === 0 ? (
        <EmptyState
          title="No queues in this project"
          body="Queues are created via the API (POST /projects/:id/queues). Once one exists it appears here instantly."
        />
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Queue</th>
                <th>Depth (queued · running · scheduled)</th>
                <th>Limits</th>
                <th>State</th>
              </tr>
            </thead>
            <tbody>
              {queues.map((queue) => (
                <QueueRow
                  key={queue.id}
                  queue={queue}
                  depth={depthByQueue.get(queue.id)}
                  isToggling={pauseResume.isPending}
                  onToggle={(pause) =>
                    pauseResume.mutate(
                      { queueId: queue.id, pause },
                      {
                        onSuccess: () =>
                          toast(pause ? `Paused ${queue.name}` : `Resumed ${queue.name}`, "success"),
                        onError: (err) => toast(errorMessage(err), "error"),
                      },
                    )
                  }
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="rail-legend">
        {DEPTH_SEGMENTS.map((seg) => (
          <span key={seg.key}>
            <span className="swatch" style={{ background: seg.color }} />
            {seg.label}
          </span>
        ))}
      </div>
    </>
  );
}
