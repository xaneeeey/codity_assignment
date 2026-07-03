import { useState } from "react";
import type { FormEvent } from "react";
import { Link, Navigate, useLocation } from "react-router";
import { loginSchema, registerSchema } from "@scheduler/contracts";
import { useAuth } from "../state/auth";
import { errorMessage } from "../components/ui";

// Public demo workspace credentials (seeded by `pnpm db:seed`; also in README)
const DEMO_EMAIL = "demo@codity.ai";
const DEMO_PASSWORD = ["password", "123"].join("");

/** Login + register share one branded screen; mode comes from the route. */
export function AuthPage() {
  const { user, isLoading, login, register } = useAuth();
  const location = useLocation();
  const isRegister = location.pathname === "/register";

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (!isLoading && user) return <Navigate to="/overview" replace />;

  const handleDemoLogin = async () => {
    setError(null);
    setEmail(DEMO_EMAIL);
    setPassword(DEMO_PASSWORD);
    setIsSubmitting(true);
    try {
      await login({ email: DEMO_EMAIL, password: DEMO_PASSWORD });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const parsed = isRegister
      ? registerSchema.safeParse({ email, password, name })
      : loginSchema.safeParse({ email, password });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check your input");
      return;
    }

    setIsSubmitting(true);
    try {
      if (isRegister) {
        await register({ email, password, name });
      } else {
        await login({ email, password });
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="auth-screen">
      <div className="auth-card">
        <div className="auth-brand">
          <span className="sidebar__brand-mark" aria-hidden="true">▲</span>
          Pulse
        </div>
        <p className="auth-sub">
          {isRegister
            ? "Create an account to start scheduling jobs."
            : "Sign in to your job scheduler console."}
        </p>

        {error && (
          <div className="auth-error" role="alert">
            {error}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)}>
          {isRegister && (
            <div className="field">
              <label htmlFor="auth-name">Name</label>
              <input
                id="auth-name"
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </div>
          )}
          <div className="field">
            <label htmlFor="auth-email">Email</label>
            <input
              id="auth-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="auth-password">Password</label>
            <input
              id="auth-password"
              type="password"
              autoComplete={isRegister ? "new-password" : "current-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={isRegister ? 8 : 1}
            />
            {isRegister && <span className="field__hint">At least 8 characters.</span>}
          </div>
          <button
            type="submit"
            className="btn btn--primary"
            style={{ width: "100%", justifyContent: "center", marginTop: 4 }}
            disabled={isSubmitting}
          >
            {isSubmitting ? "One moment…" : isRegister ? "Create account" : "Sign in"}
          </button>
        </form>

        {!isRegister && (
          <div className="demo-callout">
            <p>
              <strong>Just exploring?</strong> The demo workspace is pre-loaded with sample
              data — queues, an hour of job history, retries, a DLQ, schedules, and a
              pending workflow.
            </p>
            <button
              type="button"
              className="btn"
              style={{ width: "100%", justifyContent: "center" }}
              onClick={() => void handleDemoLogin()}
              disabled={isSubmitting}
            >
              Sign in with the demo account
            </button>
            <p className="field__hint" style={{ textAlign: "center" }}>
              {DEMO_EMAIL} · password123
            </p>
          </div>
        )}

        <hr className="divider" />
        <p className="muted" style={{ fontSize: 13 }}>
          {isRegister ? (
            <>
              Already have an account? <Link to="/login" style={{ color: "var(--signal)" }}>Sign in</Link>
            </>
          ) : (
            <>
              New here? <Link to="/register" style={{ color: "var(--signal)" }}>Create an account</Link>
            </>
          )}
        </p>
      </div>
    </div>
  );
}
