import { useState } from "react";
import type { FormEvent } from "react";
import { createProjectSchema } from "@scheduler/contracts";
import { useCreateProject, useRenameOrg, useRenameProject } from "../api/orgs";
import { useProject } from "../state/project";
import { useToast } from "../state/toast";
import { errorMessage } from "../components/ui";
import { MembersSection } from "./MembersSection";
import { RetryPoliciesSection } from "./RetryPoliciesSection";

function OrgProjectSection() {
  const { org, project, projects, selectProject } = useProject();
  const { toast } = useToast();
  const renameOrg = useRenameOrg();
  const renameProject = useRenameProject(org?.id ?? "");
  const createProject = useCreateProject(org?.id ?? "");

  const [orgName, setOrgName] = useState(org?.name ?? "");
  const [projectName, setProjectName] = useState(project?.name ?? "");
  const [newName, setNewName] = useState("");
  const [newSlug, setNewSlug] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);

  const isOwner = org?.role === "owner";

  const handleCreate = (e: FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    const parsed = createProjectSchema.safeParse({ name: newName, slug: newSlug });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setCreateError(issue ? `${issue.path.join(".")}: ${issue.message}` : "Check the form");
      return;
    }
    createProject.mutate(parsed.data, {
      onSuccess: (created) => {
        toast(`Project ${created.name} created`, "success");
        setNewName("");
        setNewSlug("");
        selectProject(created.id);
      },
      onError: (err) => setCreateError(errorMessage(err)),
    });
  };

  return (
    <section className="section" style={{ marginTop: 0 }}>
      <h2>Organization & projects</h2>
      <div className="grid-cards" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))" }}>
        <div className="card">
          <div className="field">
            <label htmlFor="set-org-name">Organization name</label>
            <input
              id="set-org-name"
              value={orgName}
              onChange={(e) => setOrgName(e.target.value)}
              disabled={!isOwner}
            />
            {!isOwner && <span className="field__hint">Only owners can rename the organization.</span>}
          </div>
          {isOwner && (
            <button
              type="button"
              className="btn btn--sm"
              disabled={renameOrg.isPending || !org || orgName.trim() === "" || orgName === org.name}
              onClick={() =>
                org &&
                renameOrg.mutate(
                  { orgId: org.id, name: orgName.trim() },
                  {
                    onSuccess: () => toast("Organization renamed", "success"),
                    onError: (err) => toast(errorMessage(err), "error"),
                  },
                )
              }
            >
              Rename organization
            </button>
          )}
        </div>

        <div className="card">
          <div className="field">
            <label htmlFor="set-project-name">Current project name</label>
            <input id="set-project-name" value={projectName} onChange={(e) => setProjectName(e.target.value)} />
            <span className="field__hint">
              {projects.length} project{projects.length === 1 ? "" : "s"} in this organization.
            </span>
          </div>
          <button
            type="button"
            className="btn btn--sm"
            disabled={renameProject.isPending || !project || projectName.trim() === "" || projectName === project.name}
            onClick={() =>
              project &&
              renameProject.mutate(
                { projectId: project.id, name: projectName.trim() },
                {
                  onSuccess: () => toast("Project renamed", "success"),
                  onError: (err) => toast(errorMessage(err), "error"),
                },
              )
            }
          >
            Rename project
          </button>
        </div>

        <form className="card" onSubmit={handleCreate}>
          <div className="field">
            <label htmlFor="set-new-name">New project</label>
            <input
              id="set-new-name"
              placeholder="Name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="set-new-slug">Slug</label>
            <input
              id="set-new-slug"
              className="mono"
              placeholder="my-project"
              value={newSlug}
              onChange={(e) => setNewSlug(e.target.value)}
            />
            {createError && <span className="field__error" role="alert">{createError}</span>}
          </div>
          <button type="submit" className="btn btn--primary btn--sm" disabled={createProject.isPending}>
            {createProject.isPending ? "Creating…" : "Create project"}
          </button>
        </form>
      </div>
    </section>
  );
}

export function SettingsPage() {
  const { org, project } = useProject();
  if (!org || !project) return null;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="sub">
            {org.name} · your role: <span className="chip">{org.role}</span>
          </p>
        </div>
      </div>

      <OrgProjectSection />
      <MembersSection orgId={org.id} isOwner={org.role === "owner"} />
      <RetryPoliciesSection projectId={project.id} />
    </>
  );
}
