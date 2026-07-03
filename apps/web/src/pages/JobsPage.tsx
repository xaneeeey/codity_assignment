import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { JOB_STATUSES } from "@scheduler/contracts";
import type { JobStatus } from "@scheduler/contracts";
import { useBulkJobAction, useJobsInfinite } from "../api/jobs";
import type { JobsFilter } from "../api/jobs";
import { useQueues } from "../api/queues";
import { useProjectId } from "../state/project";
import { useToast } from "../state/toast";
import { JobsTable } from "../components/JobsTable";
import { ConfirmDialog } from "../components/Modal";
import { EmptyState, ErrorState, Skeleton, statusColor } from "../components/ui";

const TIME_RANGES = [
  { value: "", label: "Any time" },
  { value: "1h", label: "Last hour" },
  { value: "24h", label: "Last 24h" },
  { value: "7d", label: "Last 7 days" },
] as const;

const rangeToFrom = (range: string): string | undefined => {
  const hours = range === "1h" ? 1 : range === "24h" ? 24 : range === "7d" ? 168 : null;
  if (hours === null) return undefined;
  return new Date(Date.now() - hours * 3_600_000).toISOString();
};

export function JobsPage() {
  const projectId = useProjectId();
  const [params, setParams] = useSearchParams();
  const [typeSearch, setTypeSearch] = useState(params.get("type") ?? "");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [confirm, setConfirm] = useState<"retry" | "cancel" | null>(null);
  const { toast } = useToast();

  const status = params.get("status") ?? "";
  const queueId = params.get("queueId") ?? "";
  const range = params.get("range") ?? "";

  const setParam = (key: string, value: string) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );
  };

  const filter = useMemo<JobsFilter>(() => {
    const from = rangeToFrom(range);
    return {
      ...(status ? { status: status as JobStatus } : {}),
      ...(queueId ? { queueId } : {}),
      ...(typeSearch.trim() ? { type: typeSearch.trim() } : {}),
      ...(from ? { from } : {}),
      limit: 50,
    };
  }, [status, queueId, typeSearch, range]);

  const jobsQuery = useJobsInfinite(projectId, filter);
  const queuesQuery = useQueues(projectId);
  const bulkAction = useBulkJobAction(confirm ?? "retry", projectId);

  const jobs = useMemo(
    () => jobsQuery.data?.pages.flatMap((p) => p.data) ?? [],
    [jobsQuery.data],
  );
  const queueNameById = useMemo(
    () => new Map((queuesQuery.data?.data ?? []).map((q) => [q.id, q.name])),
    [queuesQuery.data],
  );

  const toggleSelect = (jobId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(jobId)) next.delete(jobId);
      else next.add(jobId);
      return next;
    });
  };

  const toggleAll = () => {
    setSelected((prev) =>
      prev.size === jobs.length ? new Set() : new Set(jobs.map((j) => j.id)),
    );
  };

  const runBulk = (action: "retry" | "cancel") => {
    bulkAction.mutate([...selected], {
      onSuccess: ({ total, failures }) => {
        const verb = action === "retry" ? "Retried" : "Cancelled";
        if (failures.length === 0) toast(`${verb} ${total} jobs`, "success");
        else toast(`${verb} ${total - failures.length}/${total} — ${failures.length} refused`, "error");
        setSelected(new Set());
      },
    });
    setConfirm(null);
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Jobs</h1>
          <p className="sub">Every job in this project, filterable by lifecycle state.</p>
        </div>
      </div>

      <div className="row row--wrap" style={{ gap: 6, marginBottom: 12 }} role="group" aria-label="Status filter">
        <button
          type="button"
          className={`chip${status === "" ? " chip--on" : ""}`}
          onClick={() => setParam("status", "")}
        >
          all
        </button>
        {JOB_STATUSES.map((s) => (
          <button
            key={s}
            type="button"
            className={`chip${status === s ? " chip--on" : ""}`}
            onClick={() => setParam("status", status === s ? "" : s)}
          >
            <span className="badge__dot" style={{ background: statusColor(s) }} aria-hidden="true" />
            {s.replace(/_/g, " ")}
          </button>
        ))}
      </div>

      <div className="row row--wrap" style={{ gap: 10, marginBottom: 16 }}>
        <select
          aria-label="Filter by queue"
          value={queueId}
          onChange={(e) => setParam("queueId", e.target.value)}
        >
          <option value="">All queues</option>
          {(queuesQuery.data?.data ?? []).map((q) => (
            <option key={q.id} value={q.id}>
              {q.name}
            </option>
          ))}
        </select>
        <input
          aria-label="Filter by job type"
          placeholder="Filter by type…"
          value={typeSearch}
          onChange={(e) => setTypeSearch(e.target.value)}
          style={{ width: 180 }}
        />
        <select aria-label="Time range" value={range} onChange={(e) => setParam("range", e.target.value)}>
          {TIME_RANGES.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>

        {selected.size > 0 && (
          <>
            <span className="spacer" />
            <span className="muted" style={{ fontSize: 13 }}>{selected.size} selected</span>
            <button type="button" className="btn btn--sm" onClick={() => setConfirm("retry")}>
              Retry
            </button>
            <button type="button" className="btn btn--danger btn--sm" onClick={() => setConfirm("cancel")}>
              Cancel jobs
            </button>
          </>
        )}
      </div>

      {jobsQuery.isLoading ? (
        <Skeleton height={40} count={6} />
      ) : jobsQuery.isError ? (
        <ErrorState error={jobsQuery.error} retry={() => void jobsQuery.refetch()} />
      ) : jobs.length === 0 ? (
        <EmptyState
          title="No jobs match these filters"
          body="Loosen the filters, or create a job from a queue's detail page."
        />
      ) : (
        <>
          <JobsTable
            jobs={jobs}
            queueNameById={queueNameById}
            selected={selected}
            onToggleSelect={toggleSelect}
            onToggleAll={toggleAll}
          />
          {jobsQuery.hasNextPage && (
            <div className="row" style={{ justifyContent: "center", marginTop: 14 }}>
              <button
                type="button"
                className="btn"
                onClick={() => void jobsQuery.fetchNextPage()}
                disabled={jobsQuery.isFetchingNextPage}
              >
                {jobsQuery.isFetchingNextPage ? "Loading…" : "Load more"}
              </button>
            </div>
          )}
        </>
      )}

      {confirm && (
        <ConfirmDialog
          title={confirm === "retry" ? "Retry selected jobs" : "Cancel selected jobs"}
          body={
            confirm === "retry"
              ? `Re-queue ${selected.size} jobs from scratch? Attempts reset to zero.`
              : `Cancel ${selected.size} jobs? Only queued, scheduled and waiting jobs can be cancelled; dependents are cancelled too.`
          }
          confirmLabel={confirm === "retry" ? `Retry ${selected.size}` : `Cancel ${selected.size}`}
          isDanger={confirm === "cancel"}
          isPending={bulkAction.isPending}
          onConfirm={() => runBulk(confirm)}
          onCancel={() => setConfirm(null)}
        />
      )}
    </>
  );
}
