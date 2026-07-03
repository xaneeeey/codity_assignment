import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { keys } from "../lib/queryKeys";
import type { Page, WorkerDetail, WorkerSummary } from "../lib/types";
import { useLive } from "../hooks/live";

export function useWorkers(projectId: string) {
  const { pollInterval } = useLive();
  return useQuery({
    queryKey: keys.workers(projectId),
    queryFn: () => api<Page<WorkerSummary>>(`/projects/${projectId}/workers`),
    refetchInterval: pollInterval,
  });
}

export function useWorker(workerId: string | null) {
  const { pollInterval } = useLive();
  return useQuery({
    queryKey: keys.worker(workerId ?? "none"),
    queryFn: () => api<WorkerDetail>(`/workers/${workerId}`),
    enabled: workerId !== null,
    refetchInterval: pollInterval,
  });
}
