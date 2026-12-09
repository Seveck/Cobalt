/**
 * Last line of defence: if the interface itself crashes, show what happened with ways to copy
 * the error, report it and reload, instead of a blank window. Memories live in the backend and
 * are not affected by an interface crash.
 */
import { Component, useState, type ErrorInfo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Bug, Check, Copy, RotateCcw } from "lucide-react";
import { copyErrorReport, errorReportText, openIssueForm } from "@/lib/reportIssue";

interface State {
  error: Error | null;
  stack: string | null;
}

export class AppErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { error: null, stack: null };

  static getDerivedStateFromError(error: Error): State {
    return { error, stack: null };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    this.setState({ stack: [error.stack, info.componentStack].filter(Boolean).join("\n") });
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return <CrashScreen message={String(this.state.error.message || this.state.error)} stack={this.state.stack} />;
  }
}

function CrashScreen({ message, stack }: { message: string; stack: string | null }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const button =
    "inline-flex items-center gap-1.5 rounded-[2px] border border-rule bg-surface px-3 py-1.5 font-mono text-[11px] font-semibold text-bone transition-colors hover:bg-surface-2 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none";

  const copy = async () => {
    if (await copyErrorReport(message, stack)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div role="alert" className="flex h-screen items-center justify-center bg-void p-6 text-bone">
      <div className="w-full max-w-xl rounded-[2px] border border-cinnabar-rule bg-surface p-6">
        <div className="flex items-center gap-2 text-cinnabar">
          <AlertTriangle size={18} aria-hidden />
          <h1 className="font-display text-lg font-semibold tracking-tight">{t("report.crashTitle")}</h1>
        </div>
        <p className="mt-2 text-sm text-bone-muted">{t("report.crashBody")}</p>
        <pre className="mt-4 max-h-48 overflow-auto rounded-[2px] border border-rule bg-void p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all text-bone-muted">
          {message}
        </pre>
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" onClick={() => window.location.reload()} className={button}>
            <RotateCcw size={12} aria-hidden />
            {t("report.reload")}
          </button>
          <button type="button" onClick={() => void copy()} className={button}>
            {copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
            {copied ? t("report.copied") : t("report.copyError")}
          </button>
          <button
            type="button"
            onClick={() => void openIssueForm("bug", errorReportText(message, stack))}
            className={button}
          >
            <Bug size={12} aria-hidden />
            {t("report.reportError")}
          </button>
        </div>
      </div>
    </div>
  );
}
