/**
 * "Hay una versión nueva" (contract v1.26.0): shown when the startup check (or "Buscar ahora")
 * finds a newer release. "Actualizar" opens the download page (Phase 4: signed one-click
 * update); "Más tarde" hides this version for good.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDownToLine, Sparkles, X } from "lucide-react";
import { backendCall, backendOn } from "@/lib/backend";
import { usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";
import type { UpdateInfo } from "@/types/contracts";

/** Lets Ajustes' "Buscar ahora" show the same notice. */
export const UPDATE_NOTICE_EVENT = "cobalt:update-notice";

export function UpdateNotice() {
  const { t } = useTranslation();
  const reducedMotion = usePrefersReducedMotion();
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [showNotes, setShowNotes] = useState(false);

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
  const update = () => {
    void backendCall("open_update_page", { url: info.url });
    setInfo(null);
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
          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={update}
              className="inline-flex items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt px-3 py-1.5 font-mono text-[11px] font-semibold text-on-accent transition-colors hover:bg-cobalt-bright focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
            >
              <ArrowDownToLine size={12} aria-hidden />
              {t("updates.update")}
            </button>
            <button
              type="button"
              onClick={later}
              className="rounded-[2px] border border-rule px-3 py-1.5 font-mono text-[11px] text-bone-muted transition-colors hover:border-rule-strong hover:text-bone focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
            >
              {t("updates.later")}
            </button>
          </div>
        </div>
        <button
          type="button"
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
