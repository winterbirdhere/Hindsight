import { Component, type ErrorInfo, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { REWIND_COLORS, REWIND_FONTS } from "../styles/tokens";

const reloadWindow = () => window.location.reload();

/** Plain elements only: whatever broke may be the theme or a shared component. */
function FailureScreen({ message, reload }: { message: string; reload: () => void }) {
  return (
    <div
      role="alert"
      style={{
        position: "fixed", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
        gap: 14, background: REWIND_COLORS.surface, color: REWIND_COLORS.textPrimary, font: `14px/1.5 ${REWIND_FONTS.ui}`,
      }}
    >
      <span>{message}</span>
      <button
        type="button"
        onClick={reload}
        style={{
          height: 32, padding: "0 14px", borderRadius: 6, border: `1px solid ${REWIND_COLORS.hairline}`, background: "transparent",
          color: REWIND_COLORS.textPrimary, font: "inherit", cursor: "pointer",
        }}
      >
        Reload Hindsight
      </button>
    </div>
  );
}

/** Without this, an error in any screen leaves an empty black window: React removes the whole page. */
export class AppBoundary extends Component<{ children?: ReactNode; reload?: () => void }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("Hindsight hit an error.", error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <FailureScreen message="Hindsight hit an error. Your settings and Library are safe." reload={this.props.reload ?? reloadWindow} />
    );
  }
}

/** For errors before the first screen exists. */
export function showStartFailure(container: HTMLElement, error: unknown, reload = reloadWindow) {
  console.error("Could not start Hindsight", error);
  createRoot(container).render(
    <FailureScreen message="Hindsight couldn’t start. The log file has the details." reload={reload} />,
  );
}
