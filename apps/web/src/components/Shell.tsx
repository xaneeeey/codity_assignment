import { NavLink, Outlet } from "react-router";
import { useAuth } from "../state/auth";
import { useProject } from "../state/project";
import { LiveProvider } from "../hooks/live";
import { useStatsOverview } from "../api/stats";
import { PulseBar } from "./PulseBar";
import { EmptyState, Skeleton } from "./ui";

const NAV = [
  { to: "/overview", label: "Overview", icon: "M3 13h4v8H3zm7-6h4v14h-4zm7-4h4v18h-4z" },
  { to: "/queues", label: "Queues", icon: "M3 5h18v4H3zm0 5h18v4H3zm0 5h18v4H3z" },
  { to: "/jobs", label: "Jobs", icon: "M4 4h16v4H4zm0 6h10v4H4zm0 6h14v4H4z" },
  { to: "/schedules", label: "Schedules", icon: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 5h-2v6l5 3 1-1.7-4-2.3z" },
  { to: "/workers", label: "Workers", icon: "M4 4h7v7H4zm9 0h7v7h-7zM4 13h7v7H4zm9 0h7v7h-7z" },
  { to: "/dlq", label: "Dead letter", icon: "M12 2 1 21h22zm0 6 7 11H5zm-1 4v3h2v-3zm0 4v2h2v-2z" },
  { to: "/settings", label: "Settings", icon: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm9 4-2 .5a7 7 0 0 1-.7 1.7l1.1 1.8-1.4 1.4-1.8-1.1a7 7 0 0 1-1.7.7L14 21h-4l-.5-2a7 7 0 0 1-1.7-.7L6 19.4 4.6 18l1.1-1.8a7 7 0 0 1-.7-1.7L3 14v-4l2-.5a7 7 0 0 1 .7-1.7L4.6 6 6 4.6l1.8 1.1a7 7 0 0 1 1.7-.7L10 3h4l.5 2a7 7 0 0 1 1.7.7L18 4.6 19.4 6l-1.1 1.8a7 7 0 0 1 .7 1.7l2 .5z" },
] as const;

function Icon({ path }: { path: string }) {
  return (
    <svg className="navlink__icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

function DlqNavBadge({ projectId }: { projectId: string }) {
  const { data } = useStatsOverview(projectId);
  const count = data?.dlqCount ?? 0;
  if (count === 0) return null;
  return <span className="nav-badge" aria-label={`${count} dead-letter entries`}>{count}</span>;
}

function Switcher() {
  const { orgs, projects, org, project, selectOrg, selectProject } = useProject();
  return (
    <div className="sidebar__switcher">
      <select
        aria-label="Organization"
        value={org?.id ?? ""}
        onChange={(e) => selectOrg(e.target.value)}
      >
        {orgs.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
      <select
        aria-label="Project"
        value={project?.id ?? ""}
        onChange={(e) => selectProject(e.target.value)}
      >
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </div>
  );
}

export function Shell() {
  const { user, logout } = useAuth();
  const { project, isLoading } = useProject();

  if (isLoading) {
    return (
      <div className="auth-screen">
        <div style={{ width: 280 }}>
          <Skeleton height={16} count={3} />
        </div>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="auth-screen">
        <div style={{ width: "min(460px, 100%)" }}>
          <EmptyState
            title="No project yet"
            body="Your organization has no projects. Create one from the API or ask an owner to add you to a project."
          />
        </div>
      </div>
    );
  }

  return (
    <LiveProvider projectId={project.id}>
      <div className="shell">
        <PulseBar />
        <aside className="sidebar">
          <div className="sidebar__brand">
            <span className="sidebar__brand-mark" aria-hidden="true">▲</span>
            <span className="sidebar__brand-name">Pulse</span>
          </div>
          <Switcher />
          <nav aria-label="Main">
            {NAV.map((item) => (
              <NavLink key={item.to} to={item.to} className="navlink">
                <Icon path={item.icon} />
                <span className="sidebar__label">{item.label}</span>
                {item.to === "/dlq" && <DlqNavBadge projectId={project.id} />}
              </NavLink>
            ))}
          </nav>
          <div className="sidebar__user">
            <span>{user?.name}</span>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => void logout()}>
              Sign out
            </button>
          </div>
        </aside>
        <main className="shell__main">
          <Outlet />
        </main>
      </div>
    </LiveProvider>
  );
}
