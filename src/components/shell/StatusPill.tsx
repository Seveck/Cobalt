import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { Check, ChevronDown, Loader2, PauseCircle } from "lucide-react";
import { formatAiClientName } from "@/lib/format";
import { isInternalClient } from "@/lib/savings";
import { useCliActivityStore, useIngestStore, useSettingsStore, useUiStore } from "@/stores";

/** An AI counts as "working" while its latest activity is this recent. */
const AI_WORKING_WINDOW_MS = 90_000;

type PillState =
  | { kind: "paused" }
  | { kind: "importing" }
  | { kind: "ai"; name: string }
  | { kind: "updating" }
  | { kind: "upToDate" };

/**
 * One status line for the whole app, in the header: "Al día", "Actualizando tu memoria",
 * "Claude Code está trabajando"… Clicking it unfolds the indexing and live-activity rows
 * (their details, pause button and history) and folds them again.
 */
export function StatusPill() {
  const { t } = useTranslation();
  const jobs = useIngestStore((s) => s.jobs);
  const indexingPaused = useSettingsStore((s) => s.settings.capture.indexing_paused);
  const { latestActivity, activityCount } = useCliActivityStore(
    useShallow((s) => ({
      latestActivity: s.entries.find((e) => !isInternalClient(e.activity.client_name))?.activity,
      activityCount: s.entries.length,
    })),
  );
  const { open, toggle } = useUiStore(
    useShallow((s) => ({ open: s.statusDetailsOpen, toggle: s.toggleStatusDetails })),
  );

  // Re-evaluate "working" as time passes, only while an activity could still be recent.
  const latestAt = latestActivity ? Date.parse(latestActivity.timestamp) : NaN;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!Number.isFinite(latestAt)) return;
    setNow(Date.now());
    const remaining = latestAt + AI_WORKING_WINDOW_MS - Date.now();
    if (remaining <= 0) return;
    const id = window.setTimeout(() => setNow(Date.now()), remaining + 50);
    return () => window.clearTimeout(id);
  }, [latestAt]);

  let state: PillState;
  if (indexingPaused) {
    state = { kind: "paused" };
  } else if (jobs.some((j) => !j.background && j.status === "running")) {
    state = { kind: "importing" };
  } else if (latestActivity && Number.isFinite(latestAt) && now - latestAt < AI_WORKING_WINDOW_MS) {
    state = { kind: "ai", name: formatAiClientName(latestActivity.client_name) };
  } else if (jobs.some((j) => j.background && j.status === "running")) {
    state = { kind: "updating" };
  } else {
    state = { kind: "upToDate" };
  }

  const hasDetails = jobs.length > 0 || indexingPaused || activityCount > 0;
  const label =
    state.kind === "ai"
      ? t("statusPill.aiWorking", { name: state.name })
      : t(`statusPill.${state.kind}`);

  const tone =
    state.kind === "paused"
      ? "border-ochre-rule bg-ochre-wash text-ochre"
      : state.kind === "upToDate"
        ? "border-rule bg-surface text-bone-muted"
        : "border-cobalt-rule bg-cobalt-wash text-cobalt-ink";

  return (
    <button
      type="button"
      onClick={hasDetails ? toggle : undefined}
      disabled={!hasDetails}
      aria-expanded={hasDetails ? open : undefined}
      title={hasDetails ? t(open ? "statusPill.hideDetails" : "statusPill.showDetails") : undefined}
      className={`inline-flex min-w-0 shrink items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors duration-300 ease-out disabled:cursor-default ${tone} ${
        hasDetails ? "hover:brightness-125" : ""
      }`}
    >
      {state.kind === "paused" ? (
        <PauseCircle size={12} className="shrink-0" aria-hidden />
      ) : state.kind === "upToDate" ? (
        <Check size={12} className="shrink-0 text-verdigris" aria-hidden />
      ) : state.kind === "ai" ? (
        <span className="relative flex h-2 w-2 shrink-0" aria-hidden>
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-cobalt-ink opacity-60 motion-reduce:animate-none" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-cobalt-ink" />
        </span>
      ) : (
        <Loader2 size={12} className="shrink-0 animate-spin motion-reduce:animate-none" aria-hidden />
      )}
      <span className="truncate" aria-live="polite">
        {label}
      </span>
      {hasDetails && (
        <ChevronDown
          size={12}
          className={`shrink-0 opacity-70 transition-transform duration-300 ease-out ${open ? "rotate-180" : ""}`}
          aria-hidden
        />
      )}
    </button>
  );
}
