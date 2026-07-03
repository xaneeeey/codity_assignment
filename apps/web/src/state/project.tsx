import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { keys } from "../lib/queryKeys";
import type { Org, Page, Project } from "../lib/types";

/** IDs only — never tokens — in localStorage. */
const ORG_KEY = "scheduler.orgId";
const PROJECT_KEY = "scheduler.projectId";

interface ProjectState {
  orgs: readonly Org[];
  projects: readonly Project[];
  org: Org | null;
  project: Project | null;
  isLoading: boolean;
  selectOrg: (orgId: string) => void;
  selectProject: (projectId: string) => void;
}

const ProjectContext = createContext<ProjectState | null>(null);

const readStored = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

const writeStored = (key: string, value: string): void => {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // storage unavailable — selection just won't persist
  }
};

export function ProjectProvider({ children }: { children: ReactNode }) {
  const [orgId, setOrgId] = useState<string | null>(() => readStored(ORG_KEY));
  const [projectId, setProjectId] = useState<string | null>(() => readStored(PROJECT_KEY));

  const orgsQuery = useQuery({
    queryKey: keys.orgs,
    queryFn: () => api<Page<Org>>("/orgs"),
    staleTime: 60_000,
  });

  const orgs = useMemo(() => orgsQuery.data?.data ?? [], [orgsQuery.data]);
  const org = orgs.find((o) => o.id === orgId) ?? orgs[0] ?? null;

  const projectsQuery = useQuery({
    queryKey: keys.projects(org?.id ?? "none"),
    queryFn: () => api<Page<Project>>(`/orgs/${org?.id}/projects`),
    enabled: org !== null,
    staleTime: 60_000,
  });

  const projects = useMemo(() => projectsQuery.data?.data ?? [], [projectsQuery.data]);
  const project = projects.find((p) => p.id === projectId) ?? projects[0] ?? null;

  useEffect(() => {
    if (org && org.id !== orgId) setOrgId(org.id);
    if (org) writeStored(ORG_KEY, org.id);
  }, [org, orgId]);

  useEffect(() => {
    if (project && project.id !== projectId) setProjectId(project.id);
    if (project) writeStored(PROJECT_KEY, project.id);
  }, [project, projectId]);

  const selectOrg = useCallback((id: string) => {
    setOrgId(id);
    setProjectId(null);
    writeStored(ORG_KEY, id);
  }, []);

  const selectProject = useCallback((id: string) => {
    setProjectId(id);
    writeStored(PROJECT_KEY, id);
  }, []);

  const value = useMemo<ProjectState>(
    () => ({
      orgs,
      projects,
      org,
      project,
      isLoading: orgsQuery.isLoading || projectsQuery.isLoading,
      selectOrg,
      selectProject,
    }),
    [orgs, projects, org, project, orgsQuery.isLoading, projectsQuery.isLoading, selectOrg, selectProject],
  );

  return <ProjectContext.Provider value={value}>{children}</ProjectContext.Provider>;
}

export function useProject(): ProjectState {
  const ctx = useContext(ProjectContext);
  if (!ctx) throw new Error("useProject must be used within ProjectProvider");
  return ctx;
}

/** For pages that require a selected project (rendered inside the shell guard). */
export function useProjectId(): string {
  const { project } = useProject();
  if (!project) throw new Error("No project selected");
  return project.id;
}
