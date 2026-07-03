import { useMemo, useState } from "react";
import { useQueues } from "../api/queues";
import {
  useDeleteSchedule,
  useProjectSchedules,
  useRunScheduleNow,
  useToggleSchedule,
} from "../api/schedules";
import { useProjectId } from "../state/project";
import { useToast } from "../state/toast";
import { ConfirmDialog } from "../components/Modal";
import { EmptyState, ErrorState, Skeleton, Toggle, errorMessage } from "../components/ui";
import { cronToEnglish } from "../lib/cron";
import { countdown, formatDateTime } from "../lib/format";
import { useNow } from "../hooks/useNow";
import type { Schedule } from "../lib/types";
import { ScheduleModal } from "./ScheduleModal";

export function SchedulesPage() {
  const projectId = useProjectId();
  const queuesQuery = useQueues(projectId);
  const queues = useMemo(() => queuesQuery.data?.data ?? [], [queuesQuery.data]);
  const { schedules, isLoading } = useProjectSchedules(queues);
  const toggle = useToggleSchedule();
  const runNow = useRunScheduleNow(projectId);
  const remove = useDeleteSchedule();
  const { toast } = useToast();
  const now = useNow();

  const [editing, setEditing] = useState<Schedule | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [deleting, setDeleting] = useState<Schedule | null>(null);

  const queueName = (queueId: string) => queues.find((q) => q.id === queueId)?.name ?? "—";

  if (queuesQuery.isError) {
    return <ErrorState error={queuesQuery.error} retry={() => void queuesQuery.refetch()} />;
  }

  const sorted = [...schedules].sort((a, b) => a.name.localeCompare(b.name));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Schedules</h1>
          <p className="sub">Cron-driven job creation across all queues in this project.</p>
        </div>
        <button
          type="button"
          className="btn btn--primary"
          onClick={() => setIsCreating(true)}
          disabled={queues.length === 0}
        >
          New schedule
        </button>
      </div>

      {queuesQuery.isLoading || isLoading ? (
        <Skeleton height={46} count={4} />
      ) : sorted.length === 0 ? (
        <EmptyState
          title="No schedules yet"
          body="A schedule enqueues a templated job on a cron cadence — nightly cleanups, five-minute health pings, monthly reports."
          action={
            queues.length > 0 ? (
              <button type="button" className="btn btn--primary btn--sm" onClick={() => setIsCreating(true)}>
                Create the first schedule
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Name</th>
                <th>Cadence</th>
                <th>Queue</th>
                <th>Next run</th>
                <th>Last enqueued</th>
                <th>Active</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {sorted.map((schedule) => {
                const english = cronToEnglish(schedule.cronExpression);
                return (
                  <tr key={schedule.id}>
                    <td style={{ fontWeight: 600 }}>{schedule.name}</td>
                    <td>
                      <div>{english ?? <span className="mono">{schedule.cronExpression}</span>}</div>
                      {english && (
                        <div className="faint mono" style={{ fontSize: 11 }}>
                          {schedule.cronExpression} · {schedule.timezone}
                        </div>
                      )}
                    </td>
                    <td className="mono muted">{queueName(schedule.queueId)}</td>
                    <td className="mono" style={{ color: schedule.isActive ? "var(--st-scheduled)" : "var(--ink-faint)" }}>
                      {schedule.isActive ? countdown(schedule.nextRunAt, now) : "paused"}
                    </td>
                    <td className="muted mono" style={{ fontSize: 12 }}>{formatDateTime(schedule.lastEnqueuedAt)}</td>
                    <td>
                      <Toggle
                        checked={schedule.isActive}
                        label={schedule.isActive ? `Deactivate ${schedule.name}` : `Activate ${schedule.name}`}
                        disabled={toggle.isPending}
                        onChange={() =>
                          toggle.mutate(
                            { scheduleId: schedule.id, queueId: schedule.queueId },
                            { onError: (err) => toast(errorMessage(err), "error") },
                          )
                        }
                      />
                    </td>
                    <td>
                      <div className="row" style={{ gap: 6, justifyContent: "flex-end" }}>
                        <button
                          type="button"
                          className="btn btn--sm"
                          disabled={runNow.isPending}
                          onClick={() =>
                            runNow.mutate(
                              { scheduleId: schedule.id, queueId: schedule.queueId },
                              {
                                onSuccess: () => toast(`Enqueued a run of ${schedule.name}`, "success"),
                                onError: (err) => toast(errorMessage(err), "error"),
                              },
                            )
                          }
                        >
                          Run now
                        </button>
                        <button type="button" className="btn btn--ghost btn--sm" onClick={() => setEditing(schedule)}>
                          Edit
                        </button>
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          aria-label={`Delete ${schedule.name}`}
                          onClick={() => setDeleting(schedule)}
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {(isCreating || editing) && (
        <ScheduleModal
          queues={queues}
          {...(editing ? { existing: editing } : {})}
          onClose={() => {
            setIsCreating(false);
            setEditing(null);
          }}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title={`Delete ${deleting.name}`}
          body="The schedule stops enqueuing jobs. Jobs it already created are unaffected."
          confirmLabel="Delete schedule"
          isDanger
          isPending={remove.isPending}
          onConfirm={() =>
            remove.mutate(
              { scheduleId: deleting.id, queueId: deleting.queueId },
              {
                onSuccess: () => {
                  toast("Schedule deleted", "success");
                  setDeleting(null);
                },
                onError: (err) => toast(errorMessage(err), "error"),
              },
            )
          }
          onCancel={() => setDeleting(null)}
        />
      )}
    </>
  );
}
