import { useStatsOverview } from "../api/stats";
import { useLive } from "../hooks/live";
import { useProjectId } from "../state/project";
import { formatCount, formatPercent, formatTime } from "../lib/format";
import { Sparkline } from "./charts";

/**
 * Signature element: a persistent live telemetry strip across the top of the
 * shell — connection state, headline counts, and a breathing throughput line.
 */
export function PulseBar() {
  const projectId = useProjectId();
  const { isConnected } = useLive();
  const { data } = useStatsOverview(projectId);

  const counts = data?.countsByStatus ?? {};
  const sparkData = (data?.throughput ?? []).map((p) => ({
    label: formatTime(p.minute),
    total: p.completed + p.failed,
  }));

  return (
    <header className="pulse" aria-label="System pulse">
      <span className="pulse__conn">
        <span className={`pulse__dot${isConnected ? " pulse__dot--live" : ""}`} aria-hidden="true" />
        {isConnected ? "live" : "polling"}
      </span>

      <span className="pulse__stat">
        <strong style={{ color: "var(--st-queued)" }}>{formatCount(counts.queued ?? 0)}</strong>
        queued
      </span>
      <span className="pulse__stat">
        <strong style={{ color: "var(--st-running)" }}>{formatCount(counts.running ?? 0)}</strong>
        running
      </span>
      <span className="pulse__stat">
        <strong style={{ color: "var(--st-failed)" }}>{formatCount(counts.failed ?? 0)}</strong>
        failed
      </span>
      <span className="pulse__stat">
        <strong>{formatCount(data?.activeWorkers)}</strong>
        workers
      </span>
      <span className="pulse__stat">
        <strong>{formatPercent(data?.successRate)}</strong>
        success 1h
      </span>

      <div className="pulse__spark" title="Jobs finished per minute, last hour">
        {sparkData.length > 0 && <Sparkline data={sparkData} dataKey="total" />}
      </div>
    </header>
  );
}
