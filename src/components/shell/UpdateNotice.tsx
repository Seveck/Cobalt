/**
 * Update notice (contracts v1.26.0 + v1.31.0 + v1.45.0): non-blocking bottom-right card shown
 * when a newer release is found (`pending_update` on mount, `cobalt://update-available`, or
 * Ajustes' "Buscar ahora"). Leads with the primary action ("Actualizar ahora" / "Update now"
 * for in-app updates, or "Descargar la nueva versión" / "Download the new version" for
 * `.deb`/`.rpm` and dev builds) and a secondary "Más tarde" / "Later" that only hides the notice
 * for this run. "Omitir esta versión" / "Skip this version" persists dismissal via
 * `dismiss_update`, and release notes stay folded behind "Ver novedades" / "See what's new".
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDownToLine, ChevronDown, Loader2, RotateCcw, X } from "lucide-react";
import { GemIcon } from "@/components/icons/GemIcon";
import { backendCall, backendOn } from "@/lib/backend";
import { toDisplayError } from "@/lib/friendlyError";
import { usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";
import type { UpdateInfo, UpdateProgress } from "@/types/contracts";

type InstallState =
  | { kind: "idle" }
  | { kind: "downloading"; percent: number | null }
  | { kind: "installing" }
  | { kind: "installed" }
  | { kind: "failed"; message: string };

const EXIT_DURATION_MS = 200;

/** Lets Ajustes' "Buscar ahora" show the same notice. */
export const UPDATE_NOTICE_EVENT = "cobalt:update-notice";

export function UpdateNotice() {
  const { t } = useTranslation();
  const reducedMotion = usePrefersReducedMotion();
  const titleId = useId();
  const notesId = useId();

  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [closing, setClosing] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const [install, setInstall] = useState<InstallState>({ kind: "idle" });

  const hiddenVersionRef = useRef<string | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const hideNotice = useCallback(
    (version: string) => {
      hiddenVersionRef.current = version;
      clearCloseTimer();
      if (reducedMotion) {
        setInfo(null);
        setClosing(false);
        setShowNotes(false);
        setInstall({ kind: "idle" });
        return;
      }
      setClosing(true);
      closeTimerRef.current = window.setTimeout(() => {
        closeTimerRef.current = null;
        setInfo(null);
        setClosing(false);
        setShowNotes(false);
        setInstall({ kind: "idle" });
      }, EXIT_DURATION_MS);
    },
    [clearCloseTimer, reducedMotion],
  );

  useEffect(() => clearCloseTimer, [clearCloseTimer]);

  useEffect(() => {
    let cancelled = false;
    let off: (() => void) | undefined;
    void backendOn("cobalt://update-progress", (p: UpdateProgress) => {
      if (cancelled) return;
      if (p.phase === "downloading") {
        setInstall({
          kind: "downloading",
          percent: p.total ? Math.min(100, Math.round((p.downloaded / p.total) * 100)) : null,
        });
      } else if (p.phase === "installing") {
        setInstall({ kind: "installing" });
      } else {
        setInstall({ kind: "installed" });
      }
    }).then((u) => {
      if (cancelled) {
        u();
      } else {
        off = u;
      }
    });
    return () => {
      cancelled = true;
      off?.();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let off: (() => void) | undefined;

    const showIfEligible = (payload: UpdateInfo | null) => {
      if (cancelled || !payload || !payload.newer || !payload.latest) return;
      if (hiddenVersionRef.current === payload.latest) return;
      clearCloseTimer();
      setClosing(false);
      setInfo((prev) => prev ?? payload);
    };

    const askPending = () => {
      void backendCall("pending_update", {})
        .then(showIfEligible)
        .catch(() => {
          // Ignore if the backend is unavailable (e.g. non-Tauri browser preview).
        });
    };

    // Listen first, then ask: a check that finishes in between is never lost.
    void backendOn("cobalt://update-available", (payload) => {
      if (cancelled || !payload || !payload.newer || !payload.latest) return;
      if (hiddenVersionRef.current === payload.latest) return;
      clearCloseTimer();
      setClosing(false);
      setInfo(payload);
    })
      .then((u) => {
        if (cancelled) {
          u();
        } else {
          off = u;
        }
      })
      .catch(() => {})
      .finally(askPending);

    const local = (e: Event) => {
      const detail = (e as CustomEvent<UpdateInfo>).detail;
      if (!detail || !detail.newer || !detail.latest) return;
      hiddenVersionRef.current = null;
      clearCloseTimer();
      setClosing(false);
      setShowNotes(false);
      setInstall({ kind: "idle" });
      setInfo(detail);
    };
    window.addEventListener(UPDATE_NOTICE_EVENT, local);

    return () => {
      cancelled = true;
      off?.();
      window.removeEventListener(UPDATE_NOTICE_EVENT, local);
    };
  }, [clearCloseTimer]);

  if (!info || !info.newer || !info.latest) return null;

  const latest = info.latest;
  const inApp = info.install_mode === "in_app";
  const busy = install.kind === "downloading" || install.kind === "installing";
  const showActions = !busy && install.kind !== "installed";
  const hasNotes = Boolean(info.notes && info.notes.trim().length > 0);

  const later = () => {
    if (busy) return;
    hideNotice(latest);
  };

  const skipVersion = () => {
    if (busy) return;
    void backendCall("dismiss_update", { version: latest });
    hideNotice(latest);
  };

  const update = async () => {
    if (!inApp) {
      void backendCall("open_update_page", { url: info.url });
      hideNotice(latest);
      return;
    }
    setInstall({ kind: "downloading", percent: 0 });
    try {
      await backendCall("install_update", {});
      setInstall({ kind: "installed" });
    } catch (err: unknown) {
      setInstall({ kind: "failed", message: toDisplayError(err, t, "install_update").message });
    }
  };

  const progressLabel =
    install.kind === "downloading"
      ? install.percent === null
        ? t("updates.downloading")
        : t("updates.downloadingPercent", { percent: install.percent })
      : t("updates.installing");

  return (
    <aside
      role="status"
      aria-live="polite"
      aria-labelledby={titleId}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !busy) {
          e.stopPropagation();
          later();
        }
      }}
      className={`fixed right-4 bottom-4 z-50 w-[min(368px,calc(100vw-2rem))] overflow-hidden rounded-[2px] border border-cobalt-rule bg-surface/96 shadow-[0_18px_44px_rgba(0,0,0,0.62)] backdrop-blur-sm ${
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
            <GemIcon size={15} className="shrink-0 text-cobalt-ink" aria-hidden />
            <h2 id={titleId} className="truncate text-sm font-semibold tracking-tight text-bone">
              {t("updates.available", { version: latest })}
            </h2>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={later}
            aria-label={t("updates.close")}
            title={t("updates.close")}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] text-bone-subtle transition-colors duration-150 ease-out hover:bg-surface-2 hover:text-bone disabled:pointer-events-none disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-cobalt-ink focus-visible:outline-none"
          >
            <X size={14} aria-hidden />
          </button>
        </div>

        {showActions && (
          <div className={`mt-3 flex gap-2 ${inApp ? "items-center" : "flex-col"}`}>
            <button
              type="button"
              onClick={() => void update()}
              className={`inline-flex items-center justify-center gap-2 rounded-[2px] border border-cobalt-rule bg-cobalt px-4 py-2.5 text-[13px] font-semibold text-on-accent transition-colors duration-150 ease-out hover:bg-cobalt-bright focus-visible:ring-2 focus-visible:ring-cobalt-ink focus-visible:ring-offset-1 focus-visible:ring-offset-surface focus-visible:outline-none ${
                inApp ? "flex-1" : "w-full"
              }`}
            >
              <ArrowDownToLine size={15} aria-hidden />
              <span>{inApp ? t("updates.update") : t("updates.download")}</span>
            </button>

            <button
              type="button"
              onClick={later}
              className={`inline-flex items-center justify-center rounded-[2px] border border-rule px-3.5 text-xs font-medium text-bone-muted transition-colors duration-150 ease-out hover:border-rule-strong hover:bg-surface-2 hover:text-bone focus-visible:ring-2 focus-visible:ring-cobalt-ink focus-visible:ring-offset-1 focus-visible:ring-offset-surface focus-visible:outline-none ${
                inApp ? "shrink-0 py-2.5" : "w-full py-2"
              }`}
            >
              {t("updates.later")}
            </button>
          </div>
        )}

        {!inApp && showActions && (
          <p className="mt-2.5 text-[11px] leading-relaxed text-bone-muted">
            {t("updates.packageManagerHint")}
          </p>
        )}

        {busy && (
          <div
            className="mt-3"
            role="progressbar"
            aria-label={progressLabel}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={install.kind === "downloading" ? (install.percent ?? undefined) : undefined}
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
                style={{
                  width: `${install.kind === "downloading" ? (install.percent ?? 15) : 100}%`,
                }}
              />
            </div>
          </div>
        )}

        {install.kind === "installed" && (
          <div className={`${reducedMotion ? "" : "cobalt-panel-enter-up"} mt-3 space-y-2.5`}>
            <p className="text-xs text-verdigris">{t("updates.installed")}</p>
            <button
              type="button"
              onClick={() => void backendCall("restart_app", {})}
              className="inline-flex w-full items-center justify-center gap-2 rounded-[2px] border border-cobalt-rule bg-cobalt px-4 py-2.5 text-[13px] font-semibold text-on-accent transition-colors duration-150 ease-out hover:bg-cobalt-bright focus-visible:ring-2 focus-visible:ring-cobalt-ink focus-visible:ring-offset-1 focus-visible:ring-offset-surface focus-visible:outline-none"
            >
              <RotateCcw size={14} aria-hidden />
              <span>{t("updates.restartNow")}</span>
            </button>
          </div>
        )}

        {install.kind === "failed" && (
          <p role="alert" className="mt-2.5 text-[11px] leading-relaxed text-cinnabar">
            {t("updates.failed")} {install.message}
          </p>
        )}

        {(showActions || hasNotes) && (
          <div className="mt-3 border-t border-rule/80 pt-2.5">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
              {showActions && (
                <button
                  type="button"
                  onClick={skipVersion}
                  className="rounded-[2px] text-[11px] text-bone-subtle underline-offset-2 transition-colors duration-150 ease-out hover:text-bone-muted hover:underline focus-visible:ring-2 focus-visible:ring-cobalt-ink focus-visible:outline-none"
                >
                  {t("updates.skipVersion")}
                </button>
              )}

              {hasNotes && (
                <button
                  type="button"
                  aria-expanded={showNotes}
                  aria-controls={notesId}
                  onClick={() => setShowNotes((v) => !v)}
                  className="ml-auto inline-flex items-center gap-1 rounded-[2px] text-[11px] font-medium text-cobalt-ink underline-offset-2 transition-colors duration-150 ease-out hover:underline focus-visible:ring-2 focus-visible:ring-cobalt-ink focus-visible:outline-none"
                >
                  <span>{showNotes ? t("updates.hideNotes") : t("updates.showNotes")}</span>
                  <ChevronDown
                    size={12}
                    aria-hidden
                    className={`${
                      reducedMotion ? "" : "transition-transform duration-200 ease-out"
                    } ${showNotes ? "rotate-180" : ""}`}
                  />
                </button>
              )}
            </div>

            {hasNotes && (
              <div
                id={notesId}
                aria-hidden={!showNotes}
                className={`grid ${
                  reducedMotion
                    ? ""
                    : "transition-[grid-template-rows,opacity,visibility] duration-200 ease-out"
                } ${showNotes ? "visible grid-rows-[1fr] opacity-100" : "invisible grid-rows-[0fr] opacity-0"}`}
              >
                <div className="overflow-hidden">
                  <p className="mt-2.5 max-h-40 overflow-y-auto rounded-[2px] border border-rule/70 bg-void/60 p-2.5 whitespace-pre-line text-[11px] leading-relaxed text-bone-muted">
                    {info.notes}
                  </p>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
