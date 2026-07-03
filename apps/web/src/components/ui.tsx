import type { CSSProperties, ReactNode } from "react";
import type { ExecutionStatus, JobStatus, WorkerStatus } from "@scheduler/contracts";
import { ApiError } from "../lib/api";

/** Job lifecycle → token color (defined in global.css). */
export const statusColor = (status: JobStatus): string => `var(--st-${status})`;

const EXECUTION_COLOR: Record<ExecutionStatus, string> = {
  running: "var(--st-running)",
  succeeded: "var(--st-completed)",
  failed: "var(--st-failed)",
  timed_out: "var(--st-claimed)",
  lost: "var(--st-cancelled)",
};

const WORKER_COLOR: Record<WorkerStatus, string> = {
  online: "var(--ok)",
  draining: "var(--warn)",
  offline: "var(--st-cancelled)",
};

function ColorBadge({ color, label, pulse }: { color: string; label: string; pulse?: boolean }) {
  return (
    <span
      className={`badge${pulse ? " badge--running" : ""}`}
      style={{ "--badge-color": color } as CSSProperties}
    >
      <span className="badge__dot" aria-hidden="true" />
      {label.replace(/_/g, " ")}
    </span>
  );
}

export function StatusBadge({ status }: { status: JobStatus }) {
  return <ColorBadge color={statusColor(status)} label={status} pulse={status === "running"} />;
}

export function ExecutionBadge({ status }: { status: ExecutionStatus }) {
  return <ColorBadge color={EXECUTION_COLOR[status]} label={status} pulse={status === "running"} />;
}

export function WorkerBadge({ status }: { status: WorkerStatus }) {
  return <ColorBadge color={WORKER_COLOR[status]} label={status} pulse={status === "online"} />;
}

export function Skeleton({ height = 14, width, count = 1 }: { height?: number; width?: string; count?: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, i) => (
        <div
          key={i}
          className="skeleton"
          style={{ height, width: width ?? "100%", marginBottom: count > 1 ? 8 : 0 }}
          aria-hidden="true"
        />
      ))}
    </>
  );
}

export function CardSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="grid-cards">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="card">
          <Skeleton height={12} width="55%" />
          <div style={{ height: 10 }} />
          <Skeleton height={26} width="40%" />
        </div>
      ))}
    </div>
  );
}

export function EmptyState({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      <p>{body}</p>
      {action}
    </div>
  );
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  const message =
    error instanceof ApiError ? error.message : "Something went wrong while loading this view.";
  return (
    <div className="empty" role="alert">
      <h3>Couldn't load data</h3>
      <p>{message}</p>
      {retry && (
        <button type="button" className="btn btn--sm" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="switch"
      disabled={disabled ?? false}
      onClick={() => onChange(!checked)}
    />
  );
}

export const errorMessage = (err: unknown): string =>
  err instanceof ApiError ? err.message : err instanceof Error ? err.message : "Unexpected error";
