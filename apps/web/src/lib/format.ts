/** Formatting helpers — dates, durations, ids. */

export const shortId = (id: string): string => id.slice(0, 8);

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const formatDuration = (ms: number | null | undefined): string => {
  if (ms === null || ms === undefined) return "—";
  if (ms < SECOND) return `${Math.round(ms)}ms`;
  if (ms < MINUTE) return `${(ms / SECOND).toFixed(1)}s`;
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)}m ${Math.round((ms % MINUTE) / SECOND)}s`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)}h ${Math.floor((ms % HOUR) / MINUTE)}m`;
  return `${Math.floor(ms / DAY)}d ${Math.floor((ms % DAY) / HOUR)}h`;
};

/** "3s ago" / "2m ago" — pass `now` for live-ticking contexts. */
export const timeAgo = (iso: string | null | undefined, now = Date.now()): string => {
  if (!iso) return "—";
  const delta = now - new Date(iso).getTime();
  if (delta < 0) return "just now";
  if (delta < MINUTE) return `${Math.max(0, Math.floor(delta / SECOND))}s ago`;
  if (delta < HOUR) return `${Math.floor(delta / MINUTE)}m ago`;
  if (delta < DAY) return `${Math.floor(delta / HOUR)}h ago`;
  return `${Math.floor(delta / DAY)}d ago`;
};

/** Countdown to a future instant: "in 4m 12s". */
export const countdown = (iso: string | null | undefined, now = Date.now()): string => {
  if (!iso) return "—";
  const delta = new Date(iso).getTime() - now;
  if (delta <= 0) return "due now";
  if (delta < MINUTE) return `in ${Math.ceil(delta / SECOND)}s`;
  if (delta < HOUR) {
    return `in ${Math.floor(delta / MINUTE)}m ${Math.floor((delta % MINUTE) / SECOND)}s`;
  }
  if (delta < DAY) return `in ${Math.floor(delta / HOUR)}h ${Math.floor((delta % HOUR) / MINUTE)}m`;
  return `in ${Math.floor(delta / DAY)}d ${Math.floor((delta % DAY) / HOUR)}h`;
};

export const formatDateTime = (iso: string | null | undefined): string => {
  if (!iso) return "—";
  const date = new Date(iso);
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
};

export const formatTime = (iso: string): string =>
  new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

export const formatPercent = (ratio: number | null | undefined): string =>
  ratio === null || ratio === undefined ? "—" : `${(ratio * 100).toFixed(1)}%`;

export const formatCount = (n: number | null | undefined): string =>
  n === null || n === undefined ? "—" : n.toLocaleString();

/** Compute wall-clock duration of a job from claim to completion. */
export const jobDurationMs = (job: {
  firstClaimedAt: string | null;
  completedAt: string | null;
}): number | null => {
  if (!job.firstClaimedAt || !job.completedAt) return null;
  return new Date(job.completedAt).getTime() - new Date(job.firstClaimedAt).getTime();
};

/** Human-readable one-liner for a jsonb error value ({name, message}, string, or anything). */
export const errorSummary = (error: unknown): string => {
  if (error === null || error === undefined) return "—";
  if (typeof error === "string") return error;
  if (typeof error === "object") {
    const { message, name, code } = error as { message?: unknown; name?: unknown; code?: unknown };
    if (typeof message === "string") {
      const prefix = typeof name === "string" && name !== "Error" ? `${name}: ` : "";
      return `${prefix}${message}`;
    }
    if (typeof code === "string") return code;
  }
  return JSON.stringify(error);
};
