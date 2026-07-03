import { useState } from "react";
import { useExecutionLogs } from "../api/jobs";
import { EmptyState, ExecutionBadge, Skeleton } from "../components/ui";
import { errorSummary, formatDateTime, formatDuration, shortId } from "../lib/format";
import type { Execution } from "../lib/types";

function LogsViewer({ executionId }: { executionId: string }) {
  const logs = useExecutionLogs(executionId, true);
  const entries = logs.data?.pages.flatMap((p) => p.data) ?? [];

  if (logs.isLoading) return <Skeleton height={60} />;
  if (entries.length === 0) {
    return <p className="faint" style={{ fontSize: 12, padding: "6px 2px" }}>No log lines for this attempt.</p>;
  }
  return (
    <>
      <div className="log-view" role="log" aria-label="Execution logs">
        {entries.map((entry) => (
          <div key={entry.id} className="log-line">
            <time dateTime={entry.createdAt}>{formatDateTime(entry.createdAt)}</time>
            <span className={`lvl lvl--${entry.level}`}>{entry.level.toUpperCase()}</span>
            <span>
              {entry.message}
              {entry.context && Object.keys(entry.context).length > 0 && (
                <span className="faint"> {JSON.stringify(entry.context)}</span>
              )}
            </span>
          </div>
        ))}
      </div>
      {logs.hasNextPage && (
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          style={{ marginTop: 6 }}
          onClick={() => void logs.fetchNextPage()}
          disabled={logs.isFetchingNextPage}
        >
          {logs.isFetchingNextPage ? "Loading…" : "Load older lines"}
        </button>
      )}
    </>
  );
}

function ExecutionCard({ execution }: { execution: Execution }) {
  const [showLogs, setShowLogs] = useState(false);
  return (
    <div className="card" style={{ padding: 14 }}>
      <div className="row row--between row--wrap" style={{ gap: 8 }}>
        <div className="row" style={{ gap: 10 }}>
          <strong className="mono" style={{ fontSize: 13 }}>attempt {execution.attempt}</strong>
          <ExecutionBadge status={execution.status} />
        </div>
        <div className="row muted mono" style={{ fontSize: 12, gap: 14 }}>
          {execution.workerId && <span>worker {shortId(execution.workerId)}</span>}
          <span>{formatDateTime(execution.startedAt)}</span>
          <span>{formatDuration(execution.durationMs)}</span>
        </div>
      </div>
      {execution.error != null ? (
        <p className="mono" style={{ color: "var(--danger)", fontSize: 12.5, marginTop: 8, overflowWrap: "anywhere" }}>
          {errorSummary(execution.error)}
        </p>
      ) : null}
      <div style={{ marginTop: 10 }}>
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          aria-expanded={showLogs}
          onClick={() => setShowLogs((v) => !v)}
        >
          {showLogs ? "Hide logs" : "Show logs"}
        </button>
        {showLogs && (
          <div style={{ marginTop: 8 }}>
            <LogsViewer executionId={execution.id} />
          </div>
        )}
      </div>
    </div>
  );
}

export function JobExecutions({ executions }: { executions: readonly Execution[] }) {
  if (executions.length === 0) {
    return (
      <EmptyState
        title="No attempts yet"
        body="Once a worker claims this job, each attempt shows up here with its logs."
      />
    );
  }
  const ordered = [...executions].sort((a, b) => b.attempt - a.attempt);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {ordered.map((execution) => (
        <ExecutionCard key={execution.id} execution={execution} />
      ))}
    </div>
  );
}
