import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import type { createScheduleSchema, updateScheduleSchema } from "@scheduler/contracts";
import { api } from "../lib/api";
import { keys } from "../lib/queryKeys";
import type { Job, Page, Queue, Schedule } from "../lib/types";
import { useLive } from "../hooks/live";

export type CreateScheduleInput = z.input<typeof createScheduleSchema>;
export type UpdateScheduleInput = z.input<typeof updateScheduleSchema>;

/**
 * Schedules live under queues in the contract; the Schedules page is
 * project-wide, so fan out one request per queue and merge.
 */
export function useProjectSchedules(queues: readonly Queue[]) {
  const { pollInterval } = useLive();
  return useQueries({
    queries: queues.map((queue) => ({
      queryKey: keys.schedules(queue.id),
      queryFn: () => api<Page<Schedule>>(`/queues/${queue.id}/schedules`),
      refetchInterval: pollInterval,
    })),
    combine: (results) => ({
      schedules: results.flatMap((r) => r.data?.data ?? []),
      isLoading: results.some((r) => r.isLoading),
      isError: results.some((r) => r.isError),
    }),
  });
}

const invalidateSchedules = (
  queryClient: ReturnType<typeof useQueryClient>,
  queueId: string,
): void => {
  void queryClient.invalidateQueries({ queryKey: keys.schedules(queueId) });
};

export function useCreateSchedule() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ queueId, input }: { queueId: string; input: CreateScheduleInput }) =>
      api<Schedule>(`/queues/${queueId}/schedules`, { method: "POST", body: input }),
    onSuccess: (schedule) => invalidateSchedules(queryClient, schedule.queueId),
  });
}

export function useUpdateSchedule() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ scheduleId, input }: { scheduleId: string; input: UpdateScheduleInput }) =>
      api<Schedule>(`/schedules/${scheduleId}`, { method: "PATCH", body: input }),
    onSuccess: (schedule) => invalidateSchedules(queryClient, schedule.queueId),
  });
}

export function useDeleteSchedule() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ scheduleId }: { scheduleId: string; queueId: string }) =>
      api<unknown>(`/schedules/${scheduleId}`, { method: "DELETE" }),
    onSuccess: (_res, { queueId }) => invalidateSchedules(queryClient, queueId),
  });
}

/** Toggle isActive with optimistic flip inside the queue's schedule list. */
export function useToggleSchedule() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ scheduleId }: { scheduleId: string; queueId: string }) =>
      api<Schedule>(`/schedules/${scheduleId}/toggle`, { method: "POST" }),
    onMutate: async ({ scheduleId, queueId }) => {
      const key = keys.schedules(queueId);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<Page<Schedule>>(key);
      if (previous) {
        queryClient.setQueryData<Page<Schedule>>(key, {
          ...previous,
          data: previous.data.map((s) =>
            s.id === scheduleId ? { ...s, isActive: !s.isActive } : s,
          ),
        });
      }
      return { previous, queueId };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(keys.schedules(ctx.queueId), ctx.previous);
    },
    onSettled: (_data, _err, { queueId }) => invalidateSchedules(queryClient, queueId),
  });
}

export function useRunScheduleNow(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ scheduleId }: { scheduleId: string; queueId: string }) =>
      api<Job>(`/schedules/${scheduleId}/run-now`, { method: "POST" }),
    onSuccess: (_job, { queueId }) => {
      invalidateSchedules(queryClient, queueId);
      void queryClient.invalidateQueries({ queryKey: keys.jobsRoot(projectId) });
      void queryClient.invalidateQueries({ queryKey: keys.statsOverview(projectId) });
    },
  });
}
