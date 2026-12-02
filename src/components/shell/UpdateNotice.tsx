/**
 * "Hay una versión nueva" (contracts v1.26.0 + v1.31.0): shown when the startup check (or
 * "Buscar ahora") finds a newer release. Where the installation can replace itself (Windows
 * installers, macOS, AppImage) "Actualizar" downloads, verifies and installs the signed update
 * with eased progress, then offers "Reiniciar ahora". `.deb`/`.rpm` installs open the download
 * page. "Más tarde" hides this version for good.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDownToLine, Loader2, RotateCcw, Sparkles, X } from "lucide-react";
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

/** Lets Ajustes' "Buscar ahora" show the same notice. */
export const UPDATE_NOTICE_EVENT = "cobalt:update-notice";

export function UpdateNotice() {
  const { t } = useTranslation();
  const reducedMotion = usePrefersReducedMotion();
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [showNotes, setShowNotes] = useState(false);
  const [install, setInstall] = useState<InstallState>({ kind: "idle" });

  useEffect(() => {
    let off: (() => void) | undefined;
    void backendOn("cobalt://update-progress", (p: UpdateProgress) => {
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
      off = u;
    });
    return () => off?.();
  }, []);

  useEffect(() => {
    let off: (() => void) | undefined;
    void backendOn("cobalt://update-available", (payload) => setInfo(payload)).then((u) => {
      off = u;
    });
    const local = (e: Event) => setInfo((e as CustomEvent<UpdateInfo>).detail);
    window.addEventListener(UPDATE_NOTICE_EVENT, local);
    return () => {
      off?.();
      window.removeEventListener(UPDATE_NOTICE_EVENT, local);
    };
  }, []);

  if (!info || !info.newer || !info.latest) return null;
  const latest = info.latest;

  const later = () => {
    void backendCall("dismiss_update", { version: latest });
    setInfo(null);
  };
  const inApp = info.install_mode === "in_app";
  const busy = install.kind === "downloading" || install.kind === "installing";
  const update = async () => {
    if (!inApp) {
      void backendCall("open_update_page", { url: info.url });
      setInfo(null);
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

  return (
    <div
      role="status"
      aria-live="polite"
      className={`${
        reducedMotion ? "" : "cobalt-panel-enter-up"
      } fixed right-4 bottom-4 z-50 w-[340px] rounded-[2px] border border-cobalt-rule bg-surface/95 p-4 shadow-[0_18px_40px_rgba(0,0,0,0.6)] backdrop-blur-sm`}
    >
      <div className="flex items-start gap-2.5">
        <Sparkles size={16} className="mt-0.5 shrink-0 text-cobalt-ink" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-bone">
            {t("updates.available", { version: latest })}
          </div>
          <p className="mt-0.5 text-xs text-bone-muted">
            {t("updates.current", { version: info.current })}
          </p>
          {info.notes && (
            <button
              type="button"
              onClick={() => setShowNotes((v) => !v)}
              className="mt-1.5 font-mono text-[11px] text-cobalt-ink hover:underline"
            >
              {showNotes ? t("updates.hideNotes") : t("updates.showNotes")}
            </button>
          )}
          {showNotes && info.notes && (
            <p className="mt-1.5 max-h-40 overflow-y-auto whitespace-pre-line text-[11px] leading-relaxed text-bone-muted">
              {info.notes}
            </p>
          )}
          {!inApp && (
            <p className="mt-1.5 text-[11px] leading-relaxed text-bone-muted">
              {t("updates.packageManagerHint")}
            </p>
          )}
          {busy && (
            <div className="mt-3" role="progressbar" aria-valuemin={0} aria-valuemax={100}
              aria-valuenow={install.kind === "downloading" ? (install.percent ?? undefined) : undefined}>
              <div className="flex items-center gap-1.5 font-mono text-[11px] text-bone-muted">
                <Loader2 size={11} className="animate-spin" aria-hidden />
                {install.kind === "downloading"
                  ? install.percent === null
                    ? t("updates.downloading")
                    : t("updates.downloadingPercent", { percent: install.percent })
                  : t("updates.installing")}
              </div>
              <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-void">
                <div
                  className="h-full rounded-full bg-cobalt-ink transition-[width] duration-500 ease-out"
                  style={{
                    width: `${install.kind === "downloading" ? (install.percent ?? 15) : 100}%`,
                  }}
                />
              </div>
            </div>
          )}
          {install.kind === "installed" && (
            <div className="cobalt-panel-enter-up mt-3 space-y-2">
              <p className="text-xs text-verdigris">{t("updates.installed")}</p>
              <button
                type="button"
                onClick={() => void backendCall("restart_app", {})}
                className="inline-flex items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt px-3 py-1.5 font-mono text-[11px] font-semibold text-on-accent transition-colors hover:bg-cobalt-bright focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
              >
                <RotateCcw size={12} aria-hidden />
                {t("updates.restartNow")}
              </button>
            </div>
          )}
          {install.kind === "failed" && (
            <p className="mt-2 text-[11px] leading-relaxed text-cinnabar">
              {t("updates.failed")} {install.message}
            </p>
          )}
          {!busy && install.kind !== "installed" && (
          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={() => void update()}
              className="inline-flex items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt px-3 py-1.5 font-mono text-[11px] font-semibold text-on-accent transition-colors hover:bg-cobalt-bright focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
            >
              <ArrowDownToLine size={12} aria-hidden />
              {inApp ? t("updates.update") : t("updates.download")}
            </button>
            <button
              type="button"
              onClick={later}
              className="rounded-[2px] border border-rule px-3 py-1.5 font-mono text-[11px] text-bone-muted transition-colors hover:border-rule-strong hover:text-bone focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
            >
              {t("updates.later")}
            </button>
          </div>
          )}
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => setInfo(null)}
          aria-label={t("updates.close")}
          className="shrink-0 rounded-[2px] p-0.5 text-bone-subtle transition-colors hover:text-bone"
        >
          <X size={14} aria-hidden />
        </button>
      </div>
    </div>
  );
}
