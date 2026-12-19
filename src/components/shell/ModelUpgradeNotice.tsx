/**
 * Search model upgrade offer (contracts v1.50.0): non-blocking card shown to installs still on
 * an embedding model listed in `EMBEDDING_MODEL_UPGRADES`. It compares both models side by
 * side so the user decides. "Cambiar a Granite" installs the model and runs `swap_engine` on
 * the current engine; "Más tarde" hides it for this run; "No cambiar" persists
 * `dismissed_model_upgrade`. The model stays selectable in Ajustes either way.
 */
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, Search, Trash2, X } from "lucide-react";
import { formatBytes } from "@/lib/format";
import { usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";
import { useHardwareStore } from "@/stores/hardware";
import { useMemoryStore } from "@/stores/memory";
import { useSettingsStore } from "@/stores/settings";
import { EMBEDDING_MODEL_UPGRADES, type EngineKind } from "@/types/contracts";

type Step =
  | { kind: "offer" }
  | { kind: "downloading" }
  | { kind: "reindexing" }
  | { kind: "done"; fromModelId: string; reclaimable: number }
  | { kind: "removed"; freed: number }
  | { kind: "failed" };

const EXIT_DURATION_MS = 200;
/** Engines that need an endpoint from the user switch through Ajustes instead. */
const SELF_CONTAINED_ENGINES: readonly EngineKind[] = ["sqlite_vec", "usearch", "qdrant_sidecar"];

// Measured with the same build and corpus: answers that reached the AI over 68 questions, the
// Spanish ones among them, and Cobalt's background memory (USS).
const COMPARISON = {
  hits: { current: 37, next: 39, total: 68 },
  spanish: { current: 6, next: 7, total: 10 },
  memoryMb: { current: 635, next: 440 },
} as const;

export function ModelUpgradeNotice() {
  const { t } = useTranslation();
  const reducedMotion = usePrefersReducedMotion();
  const titleId = useId();

  const settings = useSettingsStore((s) => s.settings);
  const settingsLoaded = useSettingsStore((s) => s.loaded);
  const loadSettings = useSettingsStore((s) => s.loadSettings);
  const patchSettings = useSettingsStore((s) => s.patchSettings);
  const models = useHardwareStore((s) => s.models);
  const downloadProgress = useHardwareStore((s) => s.downloadProgress);
  const swapProgress = useHardwareStore((s) => s.swapProgress);
  const isSwapping = useHardwareStore((s) => s.isSwapping);
  const isInstalling = useHardwareStore((s) => s.isInstalling);
  const installEngine = useHardwareStore((s) => s.installEngine);
  const swapEngine = useHardwareStore((s) => s.swapEngine);
  const removeEngineArtifacts = useHardwareStore((s) => s.removeEngineArtifacts);
  const loadGraph = useMemoryStore((s) => s.loadGraph);

  const [step, setStep] = useState<Step>({ kind: "offer" });
  const [hidden, setHidden] = useState(false);
  const [closing, setClosing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [dismissFailed, setDismissFailed] = useState(false);
  // Kept for the whole switch: once it succeeds the settings no longer point at the old model.
  const [flowTarget, setFlowTarget] = useState<string | null>(null);

  const targetId = flowTarget ?? EMBEDDING_MODEL_UPGRADES[settings.embedding_model_id] ?? null;
  const target = targetId ? models.find((m) => m.id === targetId) : undefined;
  const busy = step.kind === "downloading" || step.kind === "reindexing";

  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(
      () => {
        setHidden(true);
        setClosing(false);
      },
      reducedMotion ? 0 : EXIT_DURATION_MS,
    );
    return () => window.clearTimeout(timer);
  }, [closing, reducedMotion]);

  const eligible =
    settingsLoaded &&
    settings.onboarding_completed &&
    targetId !== null &&
    target !== undefined &&
    settings.dismissed_model_upgrade !== targetId &&
    SELF_CONTAINED_ENGINES.includes(settings.vector_engine);
  const inFlow = step.kind !== "offer";
  // Ajustes may be running its own install or swap: never compete with it.
  const otherWorkRunning = !inFlow && (isSwapping || isInstalling);
  if (hidden || (!inFlow && (!eligible || otherWorkRunning)) || !targetId) {
    return null;
  }

  const close = () => {
    if (!busy) setClosing(true);
  };

  const dismiss = async () => {
    await patchSettings({ dismissed_model_upgrade: targetId });
    // A failed save keeps the card open with a message: closing would bring the offer back.
    if (useSettingsStore.getState().error) {
      setDismissFailed(true);
      return;
    }
    setClosing(true);
  };

  const switchModel = async () => {
    const engine = settings.vector_engine;
    setFlowTarget(targetId);
    setStep({ kind: "downloading" });
    const installed = await installEngine({ engine, model_id: targetId });
    if (!installed) {
      setStep({ kind: "failed" });
      return;
    }
    setStep({ kind: "reindexing" });
    const report = await swapEngine({
      target_engine: engine,
      target_model_id: targetId,
      external_endpoint: null,
    });
    if (!report || report.rolled_back) {
      setStep({ kind: "failed" });
      return;
    }
    await loadSettings();
    await loadGraph(undefined, { suppressArrivals: true, forceFull: true });
    // The old model is no longer used: delete it now so no 100+ MB stay behind when the card
    // is closed. Choosing it again in Ajustes downloads it again. If deleting fails, the card
    // keeps a button to retry.
    const freed = await removeEngineArtifacts(null, report.from_model_id);
    if (freed !== null) {
      setStep({ kind: "removed", freed });
      return;
    }
    setStep({
      kind: "done",
      fromModelId: report.from_model_id,
      reclaimable: report.reclaimable_bytes,
    });
  };

  const removeOld = async () => {
    if (step.kind !== "done") return;
    setRemoving(true);
    try {
      // Only the old model: the engine itself is still in use.
      const freed = await removeEngineArtifacts(null, step.fromModelId);
      if (freed !== null) setStep({ kind: "removed", freed });
    } finally {
      setRemoving(false);
    }
  };

  const downloadPercent =
    downloadProgress?.total_bytes && downloadProgress.total_bytes > 0
      ? Math.min(
          100,
          Math.round((downloadProgress.downloaded_bytes / downloadProgress.total_bytes) * 100),
        )
      : null;
  const swapPercent =
    swapProgress && swapProgress.total > 0
      ? Math.min(100, Math.round((swapProgress.processed / swapProgress.total) * 100))
      : null;
  const progressLabel =
    step.kind === "downloading"
      ? downloadPercent === null
        ? t("modelUpgrade.downloadingStart")
        : t("modelUpgrade.downloading", { percent: downloadPercent })
      : swapProgress
        ? t("modelUpgrade.reindexing", {
            processed: swapProgress.processed,
            total: swapProgress.total,
          })
        : t("modelUpgrade.reindexingStart");
  const progressValue = step.kind === "downloading" ? downloadPercent : swapPercent;

  const rows: { label: string; current: string; next: string }[] = [
    {
      label: t("modelUpgrade.rowHits"),
      current: t("modelUpgrade.outOf", {
        hits: COMPARISON.hits.current,
        total: COMPARISON.hits.total,
      }),
      next: t("modelUpgrade.outOf", { hits: COMPARISON.hits.next, total: COMPARISON.hits.total }),
    },
    {
      label: t("modelUpgrade.rowSpanish"),
      current: t("modelUpgrade.outOf", {
        hits: COMPARISON.spanish.current,
        total: COMPARISON.spanish.total,
      }),
      next: t("modelUpgrade.outOf", {
        hits: COMPARISON.spanish.next,
        total: COMPARISON.spanish.total,
      }),
    },
    {
      label: t("modelUpgrade.rowMemory"),
      current: `≈ ${COMPARISON.memoryMb.current} MB`,
      next: `≈ ${COMPARISON.memoryMb.next} MB`,
    },
    {
      label: t("modelUpgrade.rowDownload"),
      current: t("modelUpgrade.installed"),
      next: target ? formatBytes(target.size_bytes) : "—",
    },
    {
      label: t("modelUpgrade.rowIndexing"),
      current: "—",
      next: t("modelUpgrade.indexingSimilar"),
    },
  ];

  return (
    <aside
      role="status"
      aria-live="polite"
      aria-labelledby={titleId}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !busy) {
          e.stopPropagation();
          close();
        }
      }}
      className={`w-full overflow-hidden rounded-[2px] border border-cobalt-rule bg-surface/96 shadow-[0_18px_44px_rgba(0,0,0,0.62)] backdrop-blur-sm ${
        reducedMotion
          ? ""
          : closing
            ? "pointer-events-none translate-y-2 opacity-0 transition-[opacity,transform] duration-200 ease-out"
            : "cobalt-panel-enter-up"
      }`}
    >
      <div className="h-[2px] w-full bg-cobalt" aria-hidden />

      <div className="p-4">
        <div className="flex items-center justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <Search size={15} className="shrink-0 text-cobalt-ink" aria-hidden />
            <h2 id={titleId} className="truncate text-sm font-semibold tracking-tight text-bone">
              {t("modelUpgrade.title")}
            </h2>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={close}
            aria-label={t("modelUpgrade.close")}
            title={t("modelUpgrade.close")}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] text-bone-subtle transition-colors duration-150 ease-out hover:bg-surface-2 hover:text-bone disabled:pointer-events-none disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-cobalt-ink focus-visible:outline-none"
          >
            <X size={14} aria-hidden />
          </button>
        </div>

        {step.kind === "offer" && (
          <>
            <p className="mt-2 text-xs leading-relaxed text-bone-muted">{t("modelUpgrade.intro")}</p>
            <table className="mt-3 w-full border-collapse text-[11px]">
              <thead>
                <tr className="text-bone-subtle">
                  <th scope="col" className="pb-1.5 text-left font-medium">
                    <span className="sr-only">{t("modelUpgrade.title")}</span>
                  </th>
                  <th scope="col" className="pb-1.5 text-right font-medium">
                    {t("modelUpgrade.colCurrent")}
                  </th>
                  <th scope="col" className="pb-1.5 pl-3 text-right font-medium text-cobalt-ink">
                    {t("modelUpgrade.colNew")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.label} className="border-t border-rule/70">
                    <th scope="row" className="py-1.5 pr-2 text-left font-normal text-bone-muted">
                      {row.label}
                    </th>
                    <td className="py-1.5 text-right font-mono whitespace-nowrap text-bone-muted">
                      {row.current}
                    </td>
                    <td className="py-1.5 pl-3 text-right font-mono whitespace-nowrap text-bone">
                      {row.next}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2.5 text-[11px] leading-relaxed text-bone-muted">
              {t("modelUpgrade.howItWorks")}
            </p>
            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                onClick={() => void switchModel()}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-[2px] border border-cobalt-rule bg-cobalt px-4 py-2.5 text-[13px] font-semibold text-on-accent transition-colors duration-150 ease-out hover:bg-cobalt-bright focus-visible:ring-2 focus-visible:ring-cobalt-ink focus-visible:ring-offset-1 focus-visible:ring-offset-surface focus-visible:outline-none"
              >
                {t("modelUpgrade.switch")}
              </button>
              <button
                type="button"
                onClick={close}
                className="inline-flex shrink-0 items-center justify-center rounded-[2px] border border-rule px-3.5 py-2.5 text-xs font-medium text-bone-muted transition-colors duration-150 ease-out hover:border-rule-strong hover:bg-surface-2 hover:text-bone focus-visible:ring-2 focus-visible:ring-cobalt-ink focus-visible:ring-offset-1 focus-visible:ring-offset-surface focus-visible:outline-none"
              >
                {t("modelUpgrade.later")}
              </button>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-t border-rule/80 pt-2.5">
              <button
                type="button"
                onClick={() => void dismiss()}
                className="rounded-[2px] text-[11px] text-bone-subtle underline-offset-2 transition-colors duration-150 ease-out hover:text-bone-muted hover:underline focus-visible:ring-2 focus-visible:ring-cobalt-ink focus-visible:outline-none"
              >
                {t("modelUpgrade.dismiss")}
              </button>
              <span className="text-[11px] text-bone-subtle">{t("modelUpgrade.settingsHint")}</span>
            </div>
            {dismissFailed && (
              <p role="alert" className="mt-2 text-[11px] leading-relaxed text-cinnabar">
                {t("modelUpgrade.dismissFailed")}
              </p>
            )}
          </>
        )}

        {busy && (
          <div
            className="mt-3"
            role="progressbar"
            aria-label={progressLabel}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressValue ?? undefined}
          >
            <div className="flex items-center gap-1.5 font-mono text-[11px] text-bone-muted">
              <Loader2
                size={12}
                className={reducedMotion ? "shrink-0" : "shrink-0 animate-spin"}
                aria-hidden
              />
              <span>{progressLabel}</span>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-void">
              <div
                className={`h-full rounded-full bg-cobalt-ink ${
                  reducedMotion ? "" : "transition-[width] duration-300 ease-out"
                }`}
                style={{ width: `${progressValue ?? 8}%` }}
              />
            </div>
          </div>
        )}

        {step.kind === "done" && (
          <div className={`${reducedMotion ? "" : "cobalt-panel-enter-up"} mt-3 space-y-2.5`}>
            <p className="text-xs text-verdigris">{t("modelUpgrade.done")}</p>
            {step.reclaimable > 0 && (
              <button
                type="button"
                disabled={removing}
                onClick={() => void removeOld()}
                className="inline-flex w-full items-center justify-center gap-2 rounded-[2px] border border-rule px-3.5 py-2 text-xs font-medium text-bone-muted transition-colors duration-150 ease-out hover:border-rule-strong hover:bg-surface-2 hover:text-bone disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-cobalt-ink focus-visible:outline-none"
              >
                {removing ? (
                  <Loader2
                    size={13}
                    className={reducedMotion ? "" : "animate-spin"}
                    aria-hidden
                  />
                ) : (
                  <Trash2 size={13} aria-hidden />
                )}
                <span>{t("modelUpgrade.removeOld", { size: formatBytes(step.reclaimable) })}</span>
              </button>
            )}
          </div>
        )}

        {step.kind === "removed" && (
          <p className="mt-3 text-xs text-verdigris">
            {t("modelUpgrade.doneAndRemoved", { size: formatBytes(step.freed) })}
          </p>
        )}

        {step.kind === "failed" && (
          <p role="alert" className="mt-2.5 text-[11px] leading-relaxed text-cinnabar">
            {t("modelUpgrade.failed")}
          </p>
        )}
      </div>
    </aside>
  );
}
