import { useTranslation } from "react-i18next";
import {
  Archive,
  Check,
  Compass,
  FolderInput,
  Layers,
  Loader2,
  RotateCcw,
  Shield,
  X,
} from "lucide-react";
import { ErrorAlert } from "@/components/ui";
import { focusNodes } from "@/lib/focusNodes";
import { usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";
import { useAssistantStore, useMemoryStore, useSettingsStore } from "@/stores";
import type { AssistantAction, Project, Uuid } from "@/types/contracts";
import { MemoryCitationChip } from "./MemoryCitationChip";

interface AssistantActionCardProps {
  conversationId: Uuid;
  action: AssistantAction;
  projectMap: ReadonlyMap<Uuid, Project>;
}

export function AssistantActionCard({
  conversationId,
  action,
  projectMap,
}: AssistantActionCardProps) {
  const { t } = useTranslation();
  const prefersReducedMotion = usePrefersReducedMotion();

  const readOnly = useSettingsStore((s) => s.settings.read_only);
  const busyKind = useAssistantStore((s) => s.actionBusyById[action.id]);
  const actionError = useAssistantStore((s) => s.actionErrorById[action.id]);
  const confirmAction = useAssistantStore((s) => s.confirmAction);
  const rejectAction = useAssistantStore((s) => s.rejectAction);
  const undoAction = useAssistantStore((s) => s.undoAction);
  const clearActionError = useAssistantStore((s) => s.clearActionError);
  const setFullScreen = useAssistantStore((s) => s.setFullScreen);
  const fullScreen = useAssistantStore((s) => s.fullScreen);
  const graphNodes = useMemoryStore((s) => s.graph?.nodes);

  const isBusy = busyKind !== undefined;
  const { mutation } = action;

  const folderNameFor = (projectId: Uuid | null): string => {
    if (!projectId) return t("brain.globalScope");
    return projectMap.get(projectId)?.name ?? t("brain.globalScope");
  };

  let icon = <Layers size={13} className="shrink-0 text-cobalt-ink" aria-hidden />;
  let title = "";
  let previewMemoryIds: Uuid[] = [];
  let extraLine: string | null = null;

  if (mutation.kind === "create_group") {
    icon = <Layers size={13} className="shrink-0 text-cobalt-ink" aria-hidden />;
    title = t("assistant.actions.createGroupTitle", { name: mutation.name });
    previewMemoryIds = mutation.memory_ids;
    if (mutation.query) {
      extraLine = t("assistant.actions.createGroupQuery", { query: mutation.query });
    } else if (mutation.memory_ids.length > 0) {
      extraLine = t("assistant.actions.createGroupMemories", {
        count: mutation.memory_ids.length,
      });
    }
  } else if (mutation.kind === "move_to_folder") {
    icon = <FolderInput size={13} className="shrink-0 text-cobalt-ink" aria-hidden />;
    title = t("assistant.actions.moveToFolderTitle", {
      count: mutation.memory_ids.length,
      folder: folderNameFor(mutation.project_id),
    });
    previewMemoryIds = mutation.memory_ids;
  } else if (mutation.kind === "archive_memory") {
    icon = <Archive size={13} className="shrink-0 text-ochre" aria-hidden />;
    title = t("assistant.actions.archiveMemoryTitle");
    previewMemoryIds = [mutation.memory_id];
    if (mutation.reason.trim()) {
      extraLine = t("assistant.actions.archiveReasonLabel", { reason: mutation.reason.trim() });
    }
  }

  const visibleChips = previewMemoryIds.slice(0, 6);
  const hiddenChipCount = Math.max(0, previewMemoryIds.length - visibleChips.length);

  const statusBadgeClass =
    action.status === "pending"
      ? "border-cobalt-rule bg-cobalt-wash text-cobalt-ink"
      : action.status === "executed"
        ? "border-verdigris-rule bg-verdigris-wash text-verdigris"
        : action.status === "undone"
          ? "border-ochre-rule bg-ochre-wash text-ochre"
          : "border-rule bg-surface text-bone-subtle";

  const statusBadgeLabel =
    action.status === "pending"
      ? t("assistant.actions.pendingBadge")
      : action.status === "executed"
        ? t("assistant.actions.executedBadge")
        : action.status === "undone"
          ? t("assistant.actions.undoneBadge")
          : t("assistant.actions.rejectedBadge");

  const handleOpenCreatedGroupIn3D = () => {
    if (mutation.kind !== "create_group") return;
    const ids =
      mutation.memory_ids.length > 0
        ? mutation.memory_ids
        : (graphNodes ?? [])
            .filter((n) => !mutation.project_id || n.project_id === mutation.project_id)
            .map((n) => n.id);
    if (ids.length === 0) return;
    if (fullScreen) setFullScreen(false);
    focusNodes(ids, { mode: "filter", navigate: true, title: mutation.name });
  };

  return (
    <div
      className={`${
        prefersReducedMotion ? "" : "cobalt-panel-enter-up"
      } space-y-2.5 rounded-[2px] border p-3 text-xs ${
        action.status === "pending"
          ? "border-cobalt-rule/80 bg-surface-2"
          : action.status === "executed"
            ? "border-verdigris-rule/70 bg-surface-2/80"
            : "border-rule bg-surface/75"
      }`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {icon}
          <span className="font-medium text-bone">{title}</span>
        </div>
        <span
          className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.08em] ${statusBadgeClass}`}
        >
          {statusBadgeLabel}
        </span>
      </div>

      {extraLine && <p className="text-[11px] leading-snug text-bone-muted">{extraLine}</p>}

      {/* Affected memory chips */}
      {visibleChips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          {visibleChips.map((memId) => (
            <MemoryCitationChip key={memId} memoryId={memId} compact />
          ))}
          {hiddenChipCount > 0 && (
            <span className="rounded-[2px] border border-rule bg-void px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-bone-subtle">
              +{hiddenChipCount}
            </span>
          )}
        </div>
      )}

      {/* Read-only explanation when pending or executed */}
      {readOnly && (action.status === "pending" || action.status === "executed") && (
        <div className="flex items-start gap-2 rounded-[2px] border border-ochre-rule bg-ochre-wash/75 px-2.5 py-2 text-[11px] leading-snug text-ochre">
          <Shield size={12} className="mt-0.5 shrink-0" aria-hidden />
          <span>{t("assistant.actions.readOnlyDisabledHint")}</span>
        </div>
      )}

      {actionError && (
        <ErrorAlert
          error={actionError}
          compact
          onDismiss={() => clearActionError(action.id)}
        />
      )}

      {/* Action buttons */}
      {action.status === "pending" && (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-rule pt-2">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void rejectAction(conversationId, action.id)}
            className="inline-flex items-center gap-1 rounded-[2px] border border-rule-strong bg-surface px-2.5 py-1 text-xs font-medium text-bone-muted transition-colors hover:border-cinnabar-rule hover:bg-cinnabar-wash hover:text-cinnabar focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none disabled:opacity-45"
          >
            {busyKind === "reject" ? (
              <Loader2 size={11} className="animate-spin" aria-hidden />
            ) : (
              <X size={11} aria-hidden />
            )}
            {t("assistant.actions.reject")}
          </button>

          <button
            type="button"
            disabled={readOnly || isBusy}
            title={readOnly ? t("assistant.actions.readOnlyDisabledHint") : undefined}
            onClick={() => void confirmAction(conversationId, action.id)}
            className="inline-flex items-center gap-1 rounded-[2px] border border-cobalt-rule bg-cobalt px-3 py-1 text-xs font-semibold text-on-accent transition-colors hover:bg-cobalt-bright focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none disabled:opacity-45"
          >
            {busyKind === "confirm" ? (
              <Loader2 size={11} className="animate-spin" aria-hidden />
            ) : (
              <Check size={11} aria-hidden />
            )}
            {t("assistant.actions.confirm")}
          </button>
        </div>
      )}

      {action.status === "executed" && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rule pt-2">
          <span className="text-[10px] text-bone-subtle">
            {action.snapshot_id ? t("assistant.actions.snapshotSaved") : ""}
          </span>
          <div className="flex items-center gap-1.5">
            {mutation.kind === "create_group" && mutation.memory_ids.length > 0 && (
              <button
                type="button"
                onClick={handleOpenCreatedGroupIn3D}
                className="inline-flex items-center gap-1 rounded-[2px] border border-cobalt-rule bg-cobalt-wash px-2 py-1 font-mono text-[10px] font-medium text-cobalt-ink hover:bg-cobalt hover:text-on-accent"
              >
                <Compass size={10} aria-hidden />
                {t("assistant.actions.openGroupIn3D")}
              </button>
            )}
            <button
              type="button"
              disabled={readOnly || isBusy}
              title={readOnly ? t("assistant.actions.readOnlyDisabledHint") : undefined}
              onClick={() => void undoAction(conversationId, action.id)}
              className="inline-flex items-center gap-1 rounded-[2px] border border-rule-strong bg-surface px-2.5 py-1 text-xs font-medium text-bone-muted transition-colors hover:border-ochre-rule hover:bg-ochre-wash hover:text-ochre focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none disabled:opacity-45"
            >
              {busyKind === "undo" ? (
                <Loader2 size={11} className="animate-spin" aria-hidden />
              ) : (
                <RotateCcw size={11} aria-hidden />
              )}
              {t("assistant.actions.undo")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
