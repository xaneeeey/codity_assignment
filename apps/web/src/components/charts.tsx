import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { ThroughputPoint } from "../lib/types";
import { formatDuration, formatTime } from "../lib/format";

/* dataviz roles (see styles/global.css tokens) */
const GOOD = "#0ca30c";
const BAD = "#d03b3b";
const SERIES = "#3987e5";
const GRID = "#1d282f";
const AXIS = "#5c6870";
const SURFACE = "#18232a";
const INK = "#e9eef1";

const tooltipStyle = {
  backgroundColor: SURFACE,
  border: "1px solid #2e3f49",
  borderRadius: 6,
  fontSize: 12,
  color: INK,
} as const;

const tickStyle = { fill: AXIS, fontSize: 11, fontFamily: "ui-monospace, monospace" } as const;

/** Completed vs failed per minute — stacked thin bars with 2px surface gap. */
export function ThroughputChart({ data, height = 220 }: { data: ThroughputPoint[]; height?: number }) {
  const rows = data.map((p) => ({ ...p, label: formatTime(p.minute) }));
  return (
    <div style={{ width: "100%", height }}>
      <ResponsiveContainer>
        <BarChart data={rows} margin={{ top: 8, right: 8, left: -18, bottom: 0 }} barCategoryGap={1}>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="label" tick={tickStyle} tickLine={false} axisLine={{ stroke: GRID }} minTickGap={40} />
          <YAxis tick={tickStyle} tickLine={false} axisLine={false} allowDecimals={false} />
          <Tooltip
            contentStyle={tooltipStyle}
            cursor={{ fill: "rgba(255,255,255,0.04)" }}
            labelStyle={{ color: AXIS }}
          />
          <Bar dataKey="completed" name="Completed" stackId="tp" fill={GOOD} radius={[0, 0, 0, 0]} />
          <Bar dataKey="failed" name="Failed" stackId="tp" fill={BAD} radius={[3, 3, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
      <div className="rail-legend" role="list" aria-label="Chart legend">
        <span role="listitem">
          <span className="swatch" style={{ background: GOOD }} /> Completed
        </span>
        <span role="listitem">
          <span className="swatch" style={{ background: BAD }} /> Failed
        </span>
      </div>
    </div>
  );
}

/** Tiny single-series sparkline for the pulse strip — no axes, no legend. */
export function Sparkline({
  data,
  dataKey,
  color = SERIES,
  height = 26,
}: {
  data: Array<Record<string, unknown>>;
  dataKey: string;
  color?: string;
  height?: number;
}) {
  return (
    <div style={{ width: "100%", height }} aria-hidden="true">
      <ResponsiveContainer>
        <AreaChart data={data} margin={{ top: 2, right: 0, left: 0, bottom: 0 }}>
          <Area
            type="monotone"
            dataKey={dataKey}
            stroke={color}
            strokeWidth={1.5}
            fill={color}
            fillOpacity={0.12}
            isAnimationActive={false}
            dot={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Worker heartbeat concurrency sparkline (single series, labeled by its card). */
export function HeartbeatSparkline({ data }: { data: Array<{ label: string; value: number }> }) {
  return (
    <div style={{ width: "100%", height: 64 }}>
      <ResponsiveContainer>
        <LineChart data={data} margin={{ top: 4, right: 4, left: 4, bottom: 0 }}>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="label" hide />
          <YAxis hide domain={[0, "auto"]} />
          <Tooltip contentStyle={tooltipStyle} labelStyle={{ color: AXIS }} />
          <Line
            type="monotone"
            dataKey="value"
            name="Running jobs"
            stroke={SERIES}
            strokeWidth={2}
            dot={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Retry backoff curve: delay before each retry attempt (single series). */
export function BackoffCurve({ delays }: { delays: number[] }) {
  const rows = delays.map((ms, i) => ({ attempt: `#${i + 1}`, ms }));
  if (rows.length === 0) {
    return <p className="faint" style={{ fontSize: 12 }}>No retries — jobs fail permanently on first error.</p>;
  }
  return (
    <div style={{ width: "100%", height: 120 }}>
      <ResponsiveContainer>
        <BarChart data={rows} margin={{ top: 4, right: 4, left: -14, bottom: 0 }} barCategoryGap={2}>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="attempt" tick={tickStyle} tickLine={false} axisLine={{ stroke: GRID }} />
          <YAxis
            tick={tickStyle}
            tickLine={false}
            axisLine={false}
            tickFormatter={(v: number) => formatDuration(v)}
            width={68}
          />
          <Tooltip
            contentStyle={tooltipStyle}
            labelStyle={{ color: AXIS }}
            formatter={(value) => [formatDuration(Number(value)), "delay"]}
            cursor={{ fill: "rgba(255,255,255,0.04)" }}
          />
          <Bar dataKey="ms" name="Delay" fill={SERIES} radius={[3, 3, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
