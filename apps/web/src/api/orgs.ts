import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import type {
  addMemberSchema,
  createProjectSchema,
  createRetryPolicySchema,
  OrgRole,
  updateRetryPolicySchema,
} from "@scheduler/contracts";
import { api } from "../lib/api";
import { keys } from "../lib/queryKeys";
import type { Org, OrgMember, Page, Project, RetryPolicy } from "../lib/types";

export type AddMemberInput = z.input<typeof addMemberSchema>;
export type CreateProjectInput = z.input<typeof createProjectSchema>;
export type CreateRetryPolicyInput = z.input<typeof createRetryPolicySchema>;
export type UpdateRetryPolicyInput = z.input<typeof updateRetryPolicySchema>;

export function useMembers(orgId: string) {
  return useQuery({
    queryKey: keys.members(orgId),
    queryFn: () => api<Page<OrgMember>>(`/orgs/${orgId}/members`),
  });
}

export function useAddMember(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: AddMemberInput) =>
      api<OrgMember>(`/orgs/${orgId}/members`, { method: "POST", body: input }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.members(orgId) }),
  });
}

export function useUpdateMemberRole(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: OrgRole }) =>
      api<OrgMember>(`/orgs/${orgId}/members/${userId}`, { method: "PATCH", body: { role } }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.members(orgId) }),
  });
}

export function useRemoveMember(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) =>
      api<unknown>(`/orgs/${orgId}/members/${userId}`, { method: "DELETE" }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.members(orgId) }),
  });
}

export function useCreateOrg() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; slug: string }) =>
      api<Org>("/orgs", { method: "POST", body: input }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.orgs }),
  });
}

export function useCreateProject(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateProjectInput) =>
      api<Project>(`/orgs/${orgId}/projects`, { method: "POST", body: input }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.projects(orgId) }),
  });
}

export function useRenameProject(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ projectId, name }: { projectId: string; name: string }) =>
      api<Project>(`/projects/${projectId}`, { method: "PATCH", body: { name } }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.projects(orgId) }),
  });
}

export function useRenameOrg() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ orgId, name }: { orgId: string; name: string }) =>
      api<Org>(`/orgs/${orgId}`, { method: "PATCH", body: { name } }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.orgs }),
  });
}

export function useRetryPolicies(projectId: string) {
  return useQuery({
    queryKey: keys.retryPolicies(projectId),
    queryFn: () => api<Page<RetryPolicy>>(`/projects/${projectId}/retry-policies`),
  });
}

export function useCreateRetryPolicy(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateRetryPolicyInput) =>
      api<RetryPolicy>(`/projects/${projectId}/retry-policies`, { method: "POST", body: input }),
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: keys.retryPolicies(projectId) }),
  });
}

export function useUpdateRetryPolicy(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ policyId, input }: { policyId: string; input: UpdateRetryPolicyInput }) =>
      api<RetryPolicy>(`/retry-policies/${policyId}`, { method: "PATCH", body: input }),
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: keys.retryPolicies(projectId) }),
  });
}

export function useDeleteRetryPolicy(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (policyId: string) =>
      api<unknown>(`/retry-policies/${policyId}`, { method: "DELETE" }),
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: keys.retryPolicies(projectId) }),
  });
}
