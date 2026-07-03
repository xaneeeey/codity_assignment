import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/** Last-resort guard: a render crash shows a recoverable panel, not a blank page. */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("render crash:", error, info.componentStack);
  }

  override render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <div className="auth-screen">
        <div className="empty" style={{ width: "min(520px, 100%)" }}>
          <h3>Something broke while rendering</h3>
          <p className="mono" style={{ overflowWrap: "anywhere" }}>
            {this.state.error.message}
          </p>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => {
              this.setState({ error: null });
              window.location.assign("/overview");
            }}
          >
            Reload dashboard
          </button>
        </div>
      </div>
    );
  }
}
