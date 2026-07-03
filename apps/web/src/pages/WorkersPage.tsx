import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useWorker, useWorkers } from "../api/workers";
import { useQueues } from "../api/queues";
import { useProjectId } from "../state/project";
import { HeartbeatSparkline } from "../components/charts";
import { CardSkeleton, EmptyState, ErrorState, StatusBadge, WorkerBadge } from "../components/ui";
import { formatDateTime, formatTime, shortId, timeAgo } from "../lib/format";
import { useNow } from "../hooks/useNow";
import type { WorkerSummary } from "../lib/types";

function SlotsBar({ running, max }: { running: number; max: number }) {
  const slots = Math.min(max, 24);
  return (
    <div className="row" style={{ gap: 8 }}>
      <div className="slots" role="img" aria-label={`${running} of ${max} slots busy`}>
        {Array.from({ length: slots }, (_, i) => (
          <span key={i} className={`slots__slot${i < running ? " slots__slot--busy" : ""}`} />
        ))}
      </div>
      <span className="mono muted" style={{ fontSize: 12 }}>
        {running}/{max}
      </span>
    </div>
  );
}

function WorkerDrawer({ workerId, onClose }: { workerId: string; onClose: () => void }) {
  const detail = useWorker(workerId);
  const worker = detail.data;

  const heartbeatData = useMemo(
    () =>
      (worker?.heartbeats ?? [])
        .map((hb) => {
          const at = hb.createdAt ?? hb.at;
          return {
            label: at ? formatTime(at) : "",
            value: hb.runningJobs ?? 0,
          };
        })
        .reverse(),
    [worker],
  );

  return (
    <aside className="drawer" role="dialog" aria-label="Worker detail">
      <div className="row row--between" style={{ marginBottom: 14 }}>
        <h2 style={{ fontSize: 16 }} className="mono">{worker?.name ?? shortId(workerId)}</h2>
        <button type="button" className="btn btn--ghost btn--sm" aria-label="Close worker detail" onClick={onClose}>
          ✕
        </button>
      </div>

      {worker && (
        <>
          <div className="row row--wrap" style={{ gap: 8, marginBottom: 16 }}>
            <WorkerBadge status={worker.status} />
            <span className="chip">max {worker.maxConcurrency}</span>
            <span className="chip">started {formatDateTime(worker.startedAt)}</span>
          </div>

          <h3 style={{ fontSize: 12, textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--ink-muted)", marginBottom: 8 }}>
            Recent heartbeats — running jobs
          </h3>
          {heartbeatData.length > 1 ? (
            <HeartbeatSparkline data={heartbeatData} />
          ) : (
            <p className="faint" style={{ fontSize: 12 }}>Not enough heartbeat history yet.</p>
          )}

          <h3 style={{ fontSize: 12, textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--ink-muted)", margin: "18px 0 8px" }}>
            Currently running
          </h3>
          {worker.runningJobs.length === 0 ? (
            <p className="faint" style={{ fontSize: 12.5 }}>Idle — no jobs claimed right now.</p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {worker.runningJobs.map((job) => (
                <Link key={job.id} to={`/jobs/${job.id}`} className="card row row--between" style={{ padding: 10 }}>
                  <span className="mono" style={{ fontSize: 12.5, color: "var(--signal)" }}>
                    {shortId(job.id)} <span className="muted">{job.type}</span>
                  </span>
                  <StatusBadge status={job.status} />
                </Link>
              ))}
            </div>
          )}
        </>
      )}
    </aside>
  );
}

function WorkerCard({
  worker,
  queueNameById,
  now,
  onOpen,
}: {
  worker: WorkerSummary;
  queueNameById: ReadonlyMap<string, string>;
  now: number;
  onOpen: () => void;
}) {
  return (
    <button type="button" className="card card--clickable" onClick={onOpen} aria-label={`Open worker ${worker.name}`}>
      <div className="row row--between" style={{ marginBottom: 10 }}>
        <strong className="mono" style={{ fontSize: 13.5 }}>{worker.name}</strong>
        <WorkerBadge status={worker.status} />
      </div>
      <div className="muted mono" style={{ fontSize: 12, marginBottom: 10 }}>
        heartbeat {timeAgo(worker.lastHeartbeatAt, now)}
      </div>
      <SlotsBar running={worker.runningJobs} max={worker.maxConcurrency} />
      <div className="row row--wrap" style={{ gap: 5, marginTop: 12 }}>
        {worker.queueIds.length === 0 ? (
          <span className="chip">all queues</span>
        ) : (
          worker.queueIds.map((qid) => (
            <span key={qid} className="chip mono" style={{ fontSize: 11 }}>
              {queueNameById.get(qid) ?? shortId(qid)}
            </span>
          ))
        )}
      </div>
    </button>
  );
}

export function WorkersPage() {
  const projectId = useProjectId();
  const workersQuery = useWorkers(projectId);
  const queuesQuery = useQueues(projectId);
  const now = useNow();
  const [openWorkerId, setOpenWorkerId] = useState<string | null>(null);

  const queueNameById = useMemo(
    () => new Map((queuesQuery.data?.data ?? []).map((q) => [q.id, q.name])),
    [queuesQuery.data],
  );

  if (workersQuery.isLoading) {
    return (
      <>
        <div className="page-head"><h1>Workers</h1></div>
        <CardSkeleton count={3} />
      </>
    );
  }
  if (workersQuery.isError) {
    return <ErrorState error={workersQuery.error} retry={() => void workersQuery.refetch()} />;
  }

  const workers = workersQuery.data?.data ?? [];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Workers</h1>
          <p className="sub">Every worker serving this project's queues, with live heartbeats.</p>
        </div>
      </div>

      {workers.length === 0 ? (
        <EmptyState
          title="No workers connected"
          body="Start a worker process (pnpm --filter @scheduler/worker dev) and it registers here within one heartbeat."
        />
      ) : (
        <div className="grid-cards" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))" }}>
          {workers.map((worker) => (
            <WorkerCard
              key={worker.id}
              worker={worker}
              queueNameById={queueNameById}
              now={now}
              onOpen={() => setOpenWorkerId(worker.id)}
            />
          ))}
        </div>
      )}

      {openWorkerId && <WorkerDrawer workerId={openWorkerId} onClose={() => setOpenWorkerId(null)} />}
    </>
  );
}
