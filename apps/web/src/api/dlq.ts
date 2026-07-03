import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, qs } from "../lib/api";
import { keys } from "../lib/queryKeys";
import type { DlqEntry, Job, Page } from "../lib/types";
import { useLive } from "../hooks/live";

export function useDlqInfinite(projectId: string) {
  const { pollInterval } = useLive();
  return useInfiniteQuery({
    queryKey: keys.dlq(projectId),
    queryFn: ({ pageParam }) =>
      api<Page<DlqEntry>>(
        `/projects/${projectId}/dlq${qs({ cursor: pageParam || undefined, limit: 50 })}`,
      ),
    initialPageParam: "",
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    refetchInterval: pollInterval,
  });
}

const invalidateAfterRedrive = (
  queryClient: ReturnType<typeof useQueryClient>,
  projectId: string,
): void => {
  void queryClient.invalidateQueries({ queryKey: keys.dlq(projectId) });
  void queryClient.invalidateQueries({ queryKey: keys.jobsRoot(projectId) });
  void queryClient.invalidateQueries({ queryKey: keys.statsOverview(projectId) });
};

export function useRedrive(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (dlqId: string) => api<{ job: Job }>(`/dlq/${dlqId}/redrive`, { method: "POST" }),
    onSuccess: () => invalidateAfterRedrive(queryClient, projectId),
  });
}

export function useRedriveBatch(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (ids: readonly string[]) =>
      api<Page<{ dlqId: string; jobId: string }>>("/dlq/redrive-batch", {
        method: "POST",
        body: { ids },
      }),
    onSuccess: () => invalidateAfterRedrive(queryClient, projectId),
  });
}
