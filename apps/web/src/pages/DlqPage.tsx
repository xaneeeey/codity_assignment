import { Fragment, useMemo, useState } from "react";
import { Link } from "react-router";
import { useDlqInfinite, useRedrive, useRedriveBatch } from "../api/dlq";
import { useProjectId } from "../state/project";
import { useToast } from "../state/toast";
import { JsonViewer } from "../components/JsonViewer";
import { EmptyState, ErrorState, Skeleton, errorMessage } from "../components/ui";
import { errorSummary, formatDateTime, shortId } from "../lib/format";
import type { DlqEntry } from "../lib/types";

function DlqRow({
  entry,
  isSelected,
  onToggleSelect,
  onRedrive,
  isRedriving,
}: {
  entry: DlqEntry;
  isSelected: boolean;
  onToggleSelect: () => void;
  onRedrive: () => void;
  isRedriving: boolean;
}) {
  const [isExpanded, setIsExpanded] = useState(false);
  const isRedriven = entry.redrivenAt !== null;

  return (
    <Fragment>
      <tr>
        <td>
          <input
            type="checkbox"
            aria-label={`Select DLQ entry for job ${shortId(entry.jobId)}`}
            checked={isSelected}
            disabled={isRedriven}
            onChange={onToggleSelect}
          />
        </td>
        <td className="mono">{entry.jobType}</td>
        <td className="mono muted">{entry.queueName}</td>
        <td className="muted" style={{ maxWidth: 320, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {errorSummary(entry.error)}
        </td>
        <td className="num">{entry.attempts}</td>
        <td className="muted mono" style={{ fontSize: 12 }}>{formatDateTime(entry.movedAt)}</td>
        <td>
          <div className="row" style={{ gap: 6, justifyContent: "flex-end" }}>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              aria-expanded={isExpanded}
              onClick={() => setIsExpanded((v) => !v)}
            >
              {isExpanded ? "Hide" : "Inspect"}
            </button>
            {isRedriven ? (
              <span className="tooltip-host" data-tip="Already redriven — every DLQ entry can be redriven once">
                <button type="button" className="btn btn--sm" disabled>
                  Redriven
                </button>
              </span>
            ) : (
              <button type="button" className="btn btn--primary btn--sm" onClick={onRedrive} disabled={isRedriving}>
                Redrive
              </button>
            )}
          </div>
        </td>
      </tr>
      {isExpanded && (
        <tr>
          <td colSpan={7} style={{ background: "var(--bg-page)" }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "6px 0" }}>
              <div className="kv">
                <dt>Original job</dt>
                <dd>
                  <Link to={`/jobs/${entry.jobId}`} style={{ color: "var(--signal)" }}>
                    {shortId(entry.jobId)}
                  </Link>
                </dd>
                {entry.redrivenAsJobId && (
                  <>
                    <dt>Redriven as</dt>
                    <dd>
                      <Link to={`/jobs/${entry.redrivenAsJobId}`} style={{ color: "var(--signal)" }}>
                        {shortId(entry.redrivenAsJobId)}
                      </Link>
                    </dd>
                  </>
                )}
              </div>
              <JsonViewer label="Payload snapshot" value={entry.payload} defaultOpen />
              {entry.error != null ? <JsonViewer label="Error" value={entry.error} defaultOpen /> : null}
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  );
}

export function DlqPage() {
  const projectId = useProjectId();
  const dlqQuery = useDlqInfinite(projectId);
  const redrive = useRedrive(projectId);
  const redriveBatch = useRedriveBatch(projectId);
  const { toast } = useToast();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());

  const entries = useMemo(() => dlqQuery.data?.pages.flatMap((p) => p.data) ?? [], [dlqQuery.data]);
  const redrivable = entries.filter((e) => e.redrivenAt === null);

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  if (dlqQuery.isLoading) {
    return (
      <>
        <div className="page-head"><h1>Dead letter queue</h1></div>
        <Skeleton height={44} count={5} />
      </>
    );
  }
  if (dlqQuery.isError) {
    return <ErrorState error={dlqQuery.error} retry={() => void dlqQuery.refetch()} />;
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Dead letter queue</h1>
          <p className="sub">Jobs that exhausted every retry. Redrive creates a fresh copy back in its queue.</p>
        </div>
        <div className="row">
          {selected.size > 0 && (
            <button
              type="button"
              className="btn btn--primary"
              disabled={redriveBatch.isPending}
              onClick={() =>
                redriveBatch.mutate([...selected], {
                  onSuccess: (res) => {
                    toast(`Redrove ${res.data.length} entries`, "success");
                    setSelected(new Set());
                  },
                  onError: (err) => toast(errorMessage(err), "error"),
                })
              }
            >
              {redriveBatch.isPending ? "Redriving…" : `Redrive ${selected.size} selected`}
            </button>
          )}
        </div>
      </div>

      {entries.length === 0 ? (
        <EmptyState
          title="Dead letter queue is empty"
          body="Nothing has permanently failed. When a job runs out of attempts it lands here for inspection and redrive."
        />
      ) : (
        <>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th style={{ width: 32 }}>
                    <input
                      type="checkbox"
                      aria-label="Select all redrivable entries"
                      checked={redrivable.length > 0 && redrivable.every((e) => selected.has(e.id))}
                      onChange={() =>
                        setSelected((prev) =>
                          prev.size === redrivable.length
                            ? new Set()
                            : new Set(redrivable.map((e) => e.id)),
                        )
                      }
                    />
                  </th>
                  <th>Job type</th>
                  <th>Queue</th>
                  <th>Error</th>
                  <th className="num">Attempts</th>
                  <th>Moved at</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => (
                  <DlqRow
                    key={entry.id}
                    entry={entry}
                    isSelected={selected.has(entry.id)}
                    onToggleSelect={() => toggleSelect(entry.id)}
                    isRedriving={redrive.isPending}
                    onRedrive={() =>
                      redrive.mutate(entry.id, {
                        onSuccess: ({ job }) =>
                          toast(`Redriven as job ${shortId(job.id)}`, "success"),
                        onError: (err) => toast(errorMessage(err), "error"),
                      })
                    }
                  />
                ))}
              </tbody>
            </table>
          </div>
          {dlqQuery.hasNextPage && (
            <div className="row" style={{ justifyContent: "center", marginTop: 14 }}>
              <button
                type="button"
                className="btn"
                onClick={() => void dlqQuery.fetchNextPage()}
                disabled={dlqQuery.isFetchingNextPage}
              >
                {dlqQuery.isFetchingNextPage ? "Loading…" : "Load more"}
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}
