import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import type { createQueueSchema, updateQueueSchema } from "@scheduler/contracts";
import { api } from "../lib/api";
import { keys } from "../lib/queryKeys";
import type { Page, Queue, QueueStats } from "../lib/types";
import { useLive } from "../hooks/live";

export type CreateQueueInput = z.input<typeof createQueueSchema>;
export type UpdateQueueInput = z.input<typeof updateQueueSchema>;

export function useQueues(projectId: string) {
  const { pollInterval } = useLive();
  return useQuery({
    queryKey: keys.queues(projectId),
    queryFn: () => api<Page<Queue>>(`/projects/${projectId}/queues`),
    refetchInterval: pollInterval,
  });
}

export function useQueue(queueId: string) {
  return useQuery({
    queryKey: keys.queue(queueId),
    queryFn: () => api<Queue>(`/queues/${queueId}`),
  });
}

export function useQueueStats(queueId: string) {
  const { pollInterval } = useLive();
  return useQuery({
    queryKey: keys.queueStats(queueId),
    queryFn: () => api<QueueStats>(`/queues/${queueId}/stats`),
    refetchInterval: pollInterval,
  });
}

export function useCreateQueue(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateQueueInput) =>
      api<Queue>(`/projects/${projectId}/queues`, { method: "POST", body: input }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.queues(projectId) }),
  });
}

export function useUpdateQueue(queueId: string, projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateQueueInput) =>
      api<Queue>(`/queues/${queueId}`, { method: "PATCH", body: input }),
    onSuccess: (queue) => {
      queryClient.setQueryData(keys.queue(queueId), queue);
      void queryClient.invalidateQueries({ queryKey: keys.queues(projectId) });
    },
  });
}

/** Pause/resume with optimistic flip of `isPaused`. */
export function usePauseResumeQueue(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ queueId, pause }: { queueId: string; pause: boolean }) =>
      api<Queue>(`/queues/${queueId}/${pause ? "pause" : "resume"}`, { method: "POST" }),
    onMutate: async ({ queueId, pause }) => {
      await queryClient.cancelQueries({ queryKey: keys.queues(projectId) });
      const previous = queryClient.getQueryData<Page<Queue>>(keys.queues(projectId));
      if (previous) {
        queryClient.setQueryData<Page<Queue>>(keys.queues(projectId), {
          ...previous,
          data: previous.data.map((q) => (q.id === queueId ? { ...q, isPaused: pause } : q)),
        });
      }
      const previousOne = queryClient.getQueryData<Queue>(keys.queue(queueId));
      if (previousOne) {
        queryClient.setQueryData<Queue>(keys.queue(queueId), { ...previousOne, isPaused: pause });
      }
      return { previous, previousOne, queueId };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(keys.queues(projectId), ctx.previous);
      if (ctx?.previousOne) queryClient.setQueryData(keys.queue(ctx.queueId), ctx.previousOne);
    },
    onSettled: (_data, _err, { queueId }) => {
      void queryClient.invalidateQueries({ queryKey: keys.queues(projectId) });
      void queryClient.invalidateQueries({ queryKey: keys.queue(queueId) });
    },
  });
}
