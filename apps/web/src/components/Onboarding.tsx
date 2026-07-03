import { useState } from "react";
import type { FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useCreateOrg, useCreateProject } from "../api/orgs";
import { ApiError, api } from "../lib/api";
import { keys } from "../lib/queryKeys";
import type { Project } from "../lib/types";
import { useProject } from "../state/project";

const slugify = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50) || "workspace";

const randomSuffix = (): string => Math.random().toString(36).slice(2, 6);

function OnboardingCard({ title, body, children }: {
  title: string;
  body: string;
  children: React.ReactNode;
}) {
  return (
    <div className="auth-screen">
      <div className="empty" style={{ width: "min(460px, 100%)", textAlign: "left" }}>
        <h3>{title}</h3>
        <p>{body}</p>
        {children}
      </div>
    </div>
  );
}

/** First-run flow: create an organization (fresh accounts) or a first project. */
export function Onboarding() {
  const { orgs, org, selectOrg, selectProject } = useProject();
  const queryClient = useQueryClient();
  const createOrg = useCreateOrg();
  const createProject = useCreateProject(org?.id ?? "");
  const [creatingFirstProject, setCreatingFirstProject] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const busy = createOrg.isPending || createProject.isPending || creatingFirstProject;

  const fail = (err: unknown) =>
    setError(err instanceof ApiError ? err.message : "Something went wrong — try again");

  // Case: has an org but no projects, and can't create them
  if (org && org.role === "member") {
    return (
      <OnboardingCard
        title="No project yet"
        body={`"${org.name}" has no projects, and your member role can't create one. Ask an organization owner or admin to create a project or upgrade your role.`}
      >
        <p className="field__hint">
          Tip: any user can also create their own organization from a fresh account.
        </p>
      </OnboardingCard>
    );
  }

  // Case: fresh account with no organization
  if (orgs.length === 0) {
    const submit = async (e: FormEvent) => {
      e.preventDefault();
      setError(null);
      try {
        let created;
        try {
          created = await createOrg.mutateAsync({ name, slug: slugify(name) });
        } catch (err) {
          // Org slugs are globally unique — retry once with a suffix
          if (err instanceof ApiError && err.code === "CONFLICT") {
            created = await createOrg.mutateAsync({
              name,
              slug: `${slugify(name)}-${randomSuffix()}`,
            });
          } else throw err;
        }
        selectOrg(created.id);
        // The useCreateProject hook is bound to the previous (null) org, so
        // create the initial project directly against the new org id.
        setCreatingFirstProject(true);
        try {
          const project = await api<Project>(`/orgs/${created.id}/projects`, {
            method: "POST",
            body: { name: `${name.trim()} project`, slug: "main" },
          });
          await queryClient.invalidateQueries({ queryKey: keys.projects(created.id) });
          selectProject(project.id);
        } finally {
          setCreatingFirstProject(false);
        }
      } catch (err) {
        fail(err);
      }
    };
    return (
      <OnboardingCard
        title="Welcome — set up your workspace"
        body="Name your organization to get started. We'll create a first project for you alongside it."
      >
        <form onSubmit={(e) => void submit(e)}>
          <div className="field">
            <label htmlFor="onboarding-org">Organization name</label>
            <input
              id="onboarding-org"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Acme Inc"
              required
              minLength={1}
              maxLength={100}
              autoFocus
            />
            {error && <span className="field__error" role="alert">{error}</span>}
          </div>
          <button type="submit" className="btn btn--primary" disabled={busy || !name.trim()}>
            {busy ? "Creating…" : "Create organization"}
          </button>
        </form>
      </OnboardingCard>
    );
  }

  // Case: owner/admin of an org with no projects
  const submitProject = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const project = await createProject.mutateAsync({ name, slug: slugify(name) });
      selectProject(project.id);
    } catch (err) {
      fail(err);
    }
  };
  return (
    <OnboardingCard
      title="Create your first project"
      body={`"${org?.name}" has no projects yet. Projects group your queues, jobs, and workers.`}
    >
      <form onSubmit={(e) => void submitProject(e)}>
        <div className="field">
          <label htmlFor="onboarding-project">Project name</label>
          <input
            id="onboarding-project"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Main app"
            required
            minLength={1}
            maxLength={100}
            autoFocus
          />
          {error && <span className="field__error" role="alert">{error}</span>}
        </div>
        <button type="submit" className="btn btn--primary" disabled={busy || !name.trim()}>
          {busy ? "Creating…" : "Create project"}
        </button>
      </form>
    </OnboardingCard>
  );
}
