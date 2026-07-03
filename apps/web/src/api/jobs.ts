import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { z } from "zod";
import type { createJobSchema, JobStatus } from "@scheduler/contracts";
import { api, qs } from "../lib/api";
import { keys } from "../lib/queryKeys";
import type { Job, JobDetail, LogEntry, Page } from "../lib/types";
import { useLive } from "../hooks/live";

export type CreateJobInput = z.input<typeof createJobSchema>;

export interface JobsFilter {
  status?: JobStatus;
  queueId?: string;
  type?: string;
  from?: string;
  to?: string;
  limit?: number;
}

export function useJobsInfinite(projectId: string, filter: JobsFilter) {
  const { pollInterval } = useLive();
  return useInfiniteQuery({
    queryKey: keys.jobs(projectId, { ...filter }),
    queryFn: ({ pageParam }) =>
      api<Page<Job>>(
        `/projects/${projectId}/jobs${qs({ ...filter, cursor: pageParam || undefined })}`,
      ),
    initialPageParam: "",
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    refetchInterval: pollInterval,
  });
}

/** Small non-paginated helper for scoped lists (e.g. recent failures). */
export function useJobsList(projectId: string, filter: JobsFilter, enabled = true) {
  const { pollInterval } = useLive();
  return useQuery({
    queryKey: keys.jobs(projectId, { ...filter, list: true }),
    queryFn: () => api<Page<Job>>(`/projects/${projectId}/jobs${qs({ ...filter })}`),
    refetchInterval: pollInterval,
    enabled,
  });
}

export function useJob(jobId: string) {
  const { pollInterval } = useLive();
  return useQuery({
    queryKey: keys.job(jobId),
    queryFn: () => api<JobDetail>(`/jobs/${jobId}`),
    refetchInterval: pollInterval,
  });
}

export function useExecutionLogs(executionId: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: keys.executionLogs(executionId),
    queryFn: ({ pageParam }) =>
      api<Page<LogEntry>>(
        `/executions/${executionId}/logs${qs({ cursor: pageParam || undefined, limit: 100 })}`,
      ),
    initialPageParam: "",
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled,
  });
}

export function useCreateJob(queueId: string, projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateJobInput) =>
      api<Job>(`/queues/${queueId}/jobs`, { method: "POST", body: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.jobsRoot(projectId) });
      void queryClient.invalidateQueries({ queryKey: keys.statsOverview(projectId) });
      void queryClient.invalidateQueries({ queryKey: keys.queueStats(queueId) });
    },
  });
}

function useJobAction(action: "retry" | "cancel", projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (jobId: string) => api<Job>(`/jobs/${jobId}/${action}`, { method: "POST" }),
    onSuccess: (_job, jobId) => {
      void queryClient.invalidateQueries({ queryKey: keys.job(jobId) });
      void queryClient.invalidateQueries({ queryKey: keys.jobsRoot(projectId) });
      void queryClient.invalidateQueries({ queryKey: keys.statsOverview(projectId) });
      void queryClient.invalidateQueries({ queryKey: keys.dlq(projectId) });
    },
  });
}

export const useRetryJob = (projectId: string) => useJobAction("retry", projectId);
export const useCancelJob = (projectId: string) => useJobAction("cancel", projectId);

/** Bulk retry/cancel — sequential fan-out; reports per-job failures. */
export function useBulkJobAction(action: "retry" | "cancel", projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (jobIds: readonly string[]) => {
      const failures: string[] = [];
      for (const jobId of jobIds) {
        try {
          await api<Job>(`/jobs/${jobId}/${action}`, { method: "POST" });
        } catch {
          failures.push(jobId);
        }
      }
      return { total: jobIds.length, failures };
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: keys.jobsRoot(projectId) });
      void queryClient.invalidateQueries({ queryKey: keys.statsOverview(projectId) });
    },
  });
}
