import { memo, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ArrowUpRight, Check, FilterX, Loader2, Paintbrush, X } from "lucide-react";
import { GemIcon } from "@/components/icons/GemIcon";
import { useShallow } from "zustand/react/shallow";
import { focusNodes } from "@/lib/focusNodes";
import { conflictReasonI18nKey } from "@/lib/savings";
import {
  useSettingsStore,
  useThemeStore,
  type ThemeToast,
} from "@/stores";
import type { Uuid } from "@/types/contracts";

const STANDARD_TOAST_MS = 5000;
const AI_TOAST_MS = 14000;

const ThemeToastItem = memo(function ThemeToastItem({ toast }: { toast: ThemeToast }) {
  const { t } = useTranslation();
  const { activeThemeId, setActiveTheme, dismissThemeToast, markThemeToastApplied } = useThemeStore(
    useShallow((s) => ({
      activeThemeId: s.activeThemeId,
      setActiveTheme: s.setActiveTheme,
      dismissThemeToast: s.dismissThemeToast,
      markThemeToastApplied: s.markThemeToastApplied,
    })),
  );
  const patchSettings = useSettingsStore((s) => s.patchSettings);

  const [applying, setApplying] = useState(false);

  useEffect(() => {
    const duration =
      toast.durationMs ??
      (toast.kind === "ai_created" || toast.kind === "warning" ? AI_TOAST_MS : STANDARD_TOAST_MS);
    const timer = window.setTimeout(() => {
      dismissThemeToast(toast.id);
    }, duration);
    return () => window.clearTimeout(timer);
  }, [dismissThemeToast, toast.durationMs, toast.id, toast.kind]);

  const isAlreadyActive =
    Boolean(toast.themeId) && (toast.applied || activeThemeId === toast.themeId);
  const isWarning = toast.kind === "warning";

  const handleApply = async () => {
    if (!toast.themeId || applying) return;
    setApplying(true);
    try {
      const ok = await setActiveTheme(toast.themeId);
      if (ok) {
        await patchSettings({ active_theme_id: toast.themeId });
        markThemeToastApplied(toast.themeId);
      }
    } finally {
      setApplying(false);
    }
  };

  const handleOpenMemory = (memoryId: Uuid) => {
    dismissThemeToast(toast.id);
    focusNodes([memoryId]);
  };

  const handleToastAction = () => {
    if (!toast.action) return;
    dismissThemeToast(toast.id);
    toast.action.onClick();
  };

  return (
    <div
      role={isWarning ? "alert" : "status"}
      aria-live={isWarning ? "assertive" : "polite"}
      style={{ boxShadow: "var(--cobalt-shadow-elevated)" }}
      className={`cobalt-panel-enter-up pointer-events-auto flex items-start gap-2.5 rounded-[2px] border bg-surface px-3.5 py-3 text-xs text-bone ${
        isWarning ? "border-ochre-rule" : "border-cobalt-rule"
      }`}
    >
      <span
        className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] border ${
          isWarning
            ? "border-ochre-rule bg-ochre-wash text-ochre"
            : "border-cobalt-rule bg-cobalt-wash text-cobalt-ink"
        }`}
      >
        {isWarning ? (
          <AlertTriangle size={11} aria-hidden />
        ) : toast.kind === "ai_created" ? (
          <GemIcon size={11} aria-hidden />
        ) : (
          <Check size={11} aria-hidden />
        )}
      </span>

      <div className="min-w-0 flex-1 space-y-2">
        <p className="leading-snug text-bone">{toast.message}</p>

        {toast.conflicts && toast.conflicts.length > 0 && (
          <div className="space-y-1.5">
            {toast.conflicts.slice(0, 3).map((conflict) => {
              const reasonKey = conflictReasonI18nKey(conflict.reason);
              const reasonLabel = reasonKey ? t(reasonKey) : conflict.reason;
              return (
                <button
                  key={conflict.memory_id}
                  type="button"
                  onClick={() => handleOpenMemory(conflict.memory_id)}
                  className="flex w-full items-start justify-between gap-2 rounded-[2px] border border-ochre-rule/60 bg-ochre-wash/40 px-2 py-1.5 text-left transition-colors hover:border-ochre hover:bg-ochre-wash/70 focus-visible:ring-1 focus-visible:ring-ochre focus-visible:outline-none"
                >
                  <div className="min-w-0 flex-1">
                    <div className="line-clamp-2 text-[11px] leading-snug text-bone">
                      {conflict.preview}
                    </div>
                    <div className="mt-0.5 font-mono text-[10px] text-ochre">
                      {reasonLabel}
                    </div>
                  </div>
                  <ArrowUpRight size={12} className="mt-0.5 shrink-0 text-ochre" aria-hidden />
                </button>
              );
            })}
          </div>
        )}

        {toast.action && (
          <div className="flex items-center gap-2 pt-0.5">
            <button
              type="button"
              onClick={handleToastAction}
              className={`inline-flex items-center gap-1.5 rounded-[2px] border px-2.5 py-1 font-mono text-[10px] font-semibold transition-colors focus-visible:ring-1 focus-visible:outline-none ${
                isWarning
                  ? "border-ochre bg-ochre text-void hover:opacity-90 focus-visible:ring-ochre"
                  : "border-cobalt-rule bg-cobalt text-on-accent hover:bg-cobalt-bright focus-visible:ring-cobalt-ink"
              }`}
            >
              <FilterX size={11} aria-hidden />
              <span>{toast.action.label}</span>
            </button>
          </div>
        )}

        {toast.kind === "ai_created" && toast.themeId && (
          <div className="flex items-center gap-2">
            {isAlreadyActive ? (
              <span className="inline-flex items-center gap-1 rounded-[2px] border border-verdigris-rule bg-verdigris-wash px-2 py-0.5 font-mono text-[10px] font-medium text-verdigris">
                <Check size={10} aria-hidden />
                {t("store.inUse")}
              </span>
            ) : (
              <button
                type="button"
                disabled={applying}
                onClick={() => void handleApply()}
                className="inline-flex items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt px-2.5 py-1 font-mono text-[10px] font-semibold text-on-accent hover:bg-cobalt-bright disabled:opacity-45"
              >
                {applying ? (
                  <Loader2 size={10} className="animate-spin" aria-hidden />
                ) : (
                  <Paintbrush size={10} aria-hidden />
                )}
                {t("common.apply")}
              </button>
            )}
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={() => dismissThemeToast(toast.id)}
        aria-label={t("common.close")}
        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-bone-subtle hover:bg-surface-2 hover:text-bone"
      >
        <X size={12} aria-hidden />
      </button>
    </div>
  );
});

export const ThemeToastHost = memo(function ThemeToastHost() {
  const toasts = useThemeStore((s) => s.themeToasts);
  if (toasts.length === 0) return null;

  return (
    <div className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-2">
      {toasts.map((toast) => (
        <ThemeToastItem key={toast.id} toast={toast} />
      ))}
    </div>
  );
});
