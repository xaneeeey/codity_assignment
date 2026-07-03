import { useNavigate } from "react-router";
import type { Job } from "../lib/types";
import { StatusBadge } from "./ui";
import { formatDateTime, formatDuration, jobDurationMs, shortId } from "../lib/format";

interface Props {
  jobs: readonly Job[];
  queueNameById?: ReadonlyMap<string, string>;
  selected?: ReadonlySet<string>;
  onToggleSelect?: (jobId: string) => void;
  onToggleAll?: () => void;
}

/** Shared job table used by the explorer and the queue-scoped list. */
export function JobsTable({ jobs, queueNameById, selected, onToggleSelect, onToggleAll }: Props) {
  const navigate = useNavigate();
  const selectable = selected !== undefined && onToggleSelect !== undefined;
  const allSelected = selectable && jobs.length > 0 && jobs.every((j) => selected.has(j.id));

  return (
    <div className="table-wrap">
      <table className="data">
        <thead>
          <tr>
            {selectable && (
              <th style={{ width: 32 }}>
                <input
                  type="checkbox"
                  aria-label="Select all jobs on this page"
                  checked={allSelected}
                  onChange={() => onToggleAll?.()}
                />
              </th>
            )}
            <th>ID</th>
            <th>Type</th>
            {queueNameById && <th>Queue</th>}
            <th>Status</th>
            <th className="num">Priority</th>
            <th className="num">Attempts</th>
            <th>Created</th>
            <th className="num">Duration</th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((job) => (
            <tr
              key={job.id}
              className="row--link"
              onClick={() => navigate(`/jobs/${job.id}`)}
              onKeyDown={(e) => {
                if (e.key === "Enter") navigate(`/jobs/${job.id}`);
              }}
              tabIndex={0}
            >
              {selectable && (
                <td onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    aria-label={`Select job ${shortId(job.id)}`}
                    checked={selected.has(job.id)}
                    onChange={() => onToggleSelect(job.id)}
                  />
                </td>
              )}
              <td className="mono" style={{ color: "var(--signal)" }}>{shortId(job.id)}</td>
              <td className="mono">{job.type}</td>
              {queueNameById && (
                <td className="mono muted">{queueNameById.get(job.queueId) ?? shortId(job.queueId)}</td>
              )}
              <td><StatusBadge status={job.status} /></td>
              <td className="num">{job.priority}</td>
              <td className="num">
                {job.attempts}/{job.maxAttempts}
              </td>
              <td className="muted mono" style={{ fontSize: 12 }}>{formatDateTime(job.createdAt)}</td>
              <td className="num muted">{formatDuration(jobDurationMs(job))}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
