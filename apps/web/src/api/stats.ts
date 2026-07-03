import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { keys } from "../lib/queryKeys";
import type { StatsOverview } from "../lib/types";
import { useLive } from "../hooks/live";

/** Overview stats poll a bit tighter than list views — this drives the pulse strip. */
const STATS_WS_OPEN_MS = 15_000;

export function useStatsOverview(projectId: string) {
  const { pollInterval, isConnected } = useLive();
  return useQuery({
    queryKey: keys.statsOverview(projectId),
    queryFn: () => api<StatsOverview>(`/projects/${projectId}/stats/overview`),
    refetchInterval: isConnected ? STATS_WS_OPEN_MS : pollInterval,
  });
}
