import { memo, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Bell, CircleHelp, Shield } from "lucide-react";
import { GemIcon } from "@/components/icons/GemIcon";
import { useShallow } from "zustand/react/shallow";
import { usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";
import { navGroupOf } from "@/lib/navGroups";
import { StatusPill } from "./StatusPill";
import {
  useAssistantStore,
  useProposalsStore,
  useSettingsStore,
  useUiStore,
} from "@/stores";

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * Compact persistent top shell bar shown across all views.
 * Hosts the current section label, the Assistant chat toggle (+ shortcut), and the
 * Memory Proposals ("Propuestas") inbox trigger.
 */
export const TopShellBar = memo(function TopShellBar() {
  const { t } = useTranslation();
  const prefersReducedMotion = usePrefersReducedMotion();

  const activeNav = useUiStore((s) => s.activeNav);
  const setActiveNav = useUiStore((s) => s.setActiveNav);
  const activeGroup = navGroupOf(activeNav);
  const readOnly = useSettingsStore((s) => s.settings.read_only);

  const { proposalsOpen, pendingCount, toggleProposalsPanel } = useProposalsStore(
    useShallow((s) => ({
      proposalsOpen: s.open,
      pendingCount: s.pendingCount,
      toggleProposalsPanel: s.togglePanel,
    })),
  );

  const { assistantOpen, assistantStreaming, toggleAssistantPanel, closeAssistantPanel } =
    useAssistantStore(
      useShallow((s) => ({
        assistantOpen: s.panelOpen,
        assistantStreaming:
          Object.keys(s.sendingByConversation).length > 0 ||
          Object.keys(s.streamingByKey).length > 0 ||
          s.pendingNewConversation !== null,
        toggleAssistantPanel: s.togglePanel,
        closeAssistantPanel: s.closePanel,
      })),
    );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) {
        return;
      }
      if (event.key.toLowerCase() !== "j") {
        return;
      }
      if (isEditableTarget(event.target)) {
        return;
      }
      event.preventDefault();
      toggleAssistantPanel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleAssistantPanel]);

  const isMac =
    typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform ?? "");
  const assistantShortcut = isMac ? "⌘J" : "Ctrl+J";
  const assistantTooltip = t("assistant.triggerTooltip", { shortcut: assistantShortcut });

  const badgeText = pendingCount > 99 ? "99+" : String(pendingCount);
  const buttonAriaLabel =
    pendingCount > 0
      ? t("proposals.triggerAriaWithCount", { count: pendingCount })
      : t("proposals.triggerAria");

  const handleToggleProposals = () => {
    if (!proposalsOpen && assistantOpen) {
      closeAssistantPanel();
    }
    toggleProposalsPanel();
  };

  return (
    <header className="relative z-30 flex h-10 shrink-0 items-center justify-between gap-3 border-b border-rule bg-surface/95 px-4">
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="truncate font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-bone-muted">
          {activeGroup ? t(`navGroup.${activeGroup.key}`) : t("nav.help")}
        </span>
        <StatusPill />
        {readOnly && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-ochre-rule bg-ochre-wash px-1.5 py-0.5 font-mono text-[9px] font-medium uppercase tracking-[0.08em] text-ochre">
            <Shield size={9} aria-hidden />
            {t("shell.readOnly")}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => setActiveNav("help")}
          aria-current={activeNav === "help" ? "page" : undefined}
          aria-label={t("nav.help")}
          title={t("nav.help")}
          className={`inline-flex h-7 w-7 items-center justify-center rounded-[2px] border transition-colors ${
            activeNav === "help"
              ? "border-cobalt-rule bg-cobalt-wash text-cobalt-ink"
              : "border-rule bg-surface text-bone-muted hover:bg-surface-2 hover:text-bone"
          }`}
        >
          <CircleHelp size={14} aria-hidden />
        </button>
        <button
          type="button"
          onClick={toggleAssistantPanel}
          aria-expanded={assistantOpen}
          aria-controls="cobalt-assistant-panel"
          aria-label={assistantTooltip}
          title={assistantTooltip}
          className={`inline-flex h-7 items-center gap-1.5 rounded-[2px] border px-2.5 text-xs font-medium ${
            prefersReducedMotion ? "" : "transition-colors"
          } focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none ${
            assistantOpen
              ? "border-cobalt-rule bg-cobalt-wash text-bone"
              : "border-rule bg-surface-2 text-bone-muted hover:border-cobalt-rule/70 hover:text-bone"
          }`}
        >
          <GemIcon
            size={13}
            className={
              assistantOpen || assistantStreaming
                ? "shrink-0 text-cobalt-ink"
                : "shrink-0 text-bone-subtle"
            }
            aria-hidden
          />
          <span className="hidden sm:inline">{t("assistant.triggerLabel")}</span>
          {assistantStreaming ? (
            <span
              className={`h-1.5 w-1.5 rounded-full bg-cobalt-ink ${
                prefersReducedMotion ? "" : "animate-pulse"
              }`}
              aria-hidden
            />
          ) : (
            <kbd className="hidden rounded-[2px] border border-rule bg-void px-1 py-0.5 font-mono text-[9px] leading-none text-bone-subtle md:inline">
              {assistantShortcut}
            </kbd>
          )}
        </button>

        <button
          type="button"
          onClick={handleToggleProposals}
          aria-expanded={proposalsOpen}
          aria-controls="cobalt-proposals-panel"
          aria-label={buttonAriaLabel}
          title={buttonAriaLabel}
          className={`inline-flex h-7 items-center gap-1.5 rounded-[2px] border px-2.5 text-xs font-medium ${
            prefersReducedMotion ? "" : "transition-colors"
          } focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none ${
            proposalsOpen
              ? "border-cobalt-rule bg-cobalt-wash text-bone"
              : pendingCount > 0
                ? "border-cobalt-rule/80 bg-surface-2 text-bone hover:border-cobalt-rule hover:bg-cobalt-wash"
                : "border-rule bg-surface-2 text-bone-muted hover:border-rule-strong hover:text-bone"
          }`}
        >
          <Bell
            size={13}
            className={
              proposalsOpen || pendingCount > 0
                ? "shrink-0 text-cobalt-ink"
                : "shrink-0 text-bone-subtle"
            }
            aria-hidden
          />
          <span className="hidden sm:inline">{t("proposals.title")}</span>
          {pendingCount > 0 && (
            <span className="inline-flex min-w-[1.25rem] items-center justify-center rounded-[2px] bg-cobalt px-1.5 py-0.5 font-mono text-[10px] leading-none font-semibold tabular-nums text-on-accent">
              {badgeText}
            </span>
          )}
        </button>
      </div>
    </header>
  );
});
