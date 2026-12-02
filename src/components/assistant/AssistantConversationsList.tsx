import { memo, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import {
  Check,
  Loader2,
  MessageSquare,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { formatAssistantRelativeTime } from "@/lib/assistant";
import { staggerStyle } from "@/lib/motion";
import { usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";
import { useVirtualList } from "@/lib/useVirtualList";
import { useAssistantStore } from "@/stores";
import type { Project, Uuid } from "@/types/contracts";

interface AssistantConversationsListProps {
  projectMap: ReadonlyMap<Uuid, Project>;
  onSelectComplete?: () => void;
}

export const AssistantConversationsList = memo(function AssistantConversationsList({
  projectMap,
  onSelectComplete,
}: AssistantConversationsListProps) {
  const { t } = useTranslation();
  const prefersReducedMotion = usePrefersReducedMotion();
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const {
    conversations,
    conversationsLoading,
    activeConversationId,
    sendingByConversation,
    selectConversation,
    startNewConversation,
    renameConversation,
    deleteConversation,
  } = useAssistantStore(
    useShallow((s) => ({
      conversations: s.conversations,
      conversationsLoading: s.conversationsLoading,
      activeConversationId: s.activeConversationId,
      sendingByConversation: s.sendingByConversation,
      selectConversation: s.selectConversation,
      startNewConversation: s.startNewConversation,
      renameConversation: s.renameConversation,
      deleteConversation: s.deleteConversation,
    })),
  );

  const virtualRange = useVirtualList({
    rowCount: conversations.length,
    estimateRowHeight: 54,
    gap: 4,
    overscan: 6,
    threshold: 20,
    scrollElementRef: scrollContainerRef,
  });

  const [renamingId, setRenamingId] = useState<Uuid | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);

  const [confirmDeleteId, setConfirmDeleteId] = useState<Uuid | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  useEffect(() => {
    if (renamingId) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [renamingId]);

  const handleCommitRename = async (id: Uuid) => {
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setRenamingId(null);
      return;
    }
    setRenameBusy(true);
    try {
      const ok = await renameConversation(id, trimmed);
      if (ok) setRenamingId(null);
    } finally {
      setRenameBusy(false);
    }
  };

  const handleConfirmDelete = async (id: Uuid) => {
    setDeleteBusy(true);
    try {
      const ok = await deleteConversation(id);
      if (ok) setConfirmDeleteId(null);
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-rule px-3 py-2.5">
        <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-bone-subtle">
          {t("assistant.conversations")}
        </span>
        <button
          type="button"
          onClick={() => {
            startNewConversation();
            onSelectComplete?.();
          }}
          className="inline-flex items-center gap-1 rounded-[2px] border border-cobalt-rule/70 bg-cobalt-wash/70 px-2 py-1 font-mono text-[10px] font-medium text-cobalt-ink transition-colors hover:bg-cobalt hover:text-on-accent"
        >
          <Plus size={11} aria-hidden />
          {t("assistant.newChat")}
        </button>
      </div>

      <div ref={scrollContainerRef} className="flex-1 overflow-y-auto p-2">
        {conversationsLoading && conversations.length === 0 ? (
          <div className="flex items-center justify-center py-8 text-bone-subtle">
            <Loader2 size={14} className="animate-spin" aria-hidden />
          </div>
        ) : conversations.length === 0 ? (
          <p className="px-2 py-8 text-center text-xs text-bone-subtle">
            {t("assistant.conversationList.empty")}
          </p>
        ) : (
          <div
            className="space-y-1"
            style={
              virtualRange.virtualized
                ? {
                    paddingTop: virtualRange.paddingTop,
                    paddingBottom: virtualRange.paddingBottom,
                  }
                : undefined
            }
          >
            {conversations
              .slice(virtualRange.startIndex, virtualRange.endIndex + 1)
              .map((conv, localIdx) => {
                const idx = virtualRange.startIndex + localIdx;
                const isSelected = conv.id === activeConversationId;
                const isStreaming = Boolean(sendingByConversation[conv.id]);
                const isRenaming = renamingId === conv.id;
                const isDeleting = confirmDeleteId === conv.id;
                const project = conv.project_id ? projectMap.get(conv.project_id) ?? null : null;

                return (
                  <div
                    key={conv.id}
                    ref={virtualRange.virtualized ? virtualRange.getRowRef(idx) : undefined}
                    style={
                      prefersReducedMotion || virtualRange.virtualized
                        ? undefined
                        : staggerStyle(idx, 18, 10)
                    }
                    className={`${
                      prefersReducedMotion || virtualRange.virtualized
                        ? ""
                        : "cobalt-stagger-item"
                    } group rounded-[2px] border transition-colors ${
                      isSelected
                        ? "border-cobalt-rule bg-cobalt-wash/70 text-bone"
                        : "border-transparent bg-transparent text-bone-muted hover:border-rule hover:bg-surface-2 hover:text-bone"
                    }`}
                  >
                {isRenaming ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleCommitRename(conv.id);
                    }}
                    className="flex items-center gap-1 p-1.5"
                  >
                    <input
                      ref={renameInputRef}
                      type="text"
                      maxLength={100}
                      value={renameDraft}
                      disabled={renameBusy}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.stopPropagation();
                          setRenamingId(null);
                        }
                      }}
                      className="h-7 min-w-0 flex-1 rounded-[2px] border border-cobalt-rule bg-void px-2 text-xs text-bone focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={renameBusy || !renameDraft.trim()}
                      aria-label={t("assistant.conversationList.saveRename")}
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[2px] border border-cobalt-rule bg-cobalt text-on-accent disabled:opacity-45"
                    >
                      {renameBusy ? (
                        <Loader2 size={11} className="animate-spin" aria-hidden />
                      ) : (
                        <Check size={11} aria-hidden />
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={renameBusy}
                      onClick={() => setRenamingId(null)}
                      aria-label={t("common.cancel")}
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[2px] border border-rule bg-surface text-bone-muted hover:text-bone"
                    >
                      <X size={11} aria-hidden />
                    </button>
                  </form>
                ) : isDeleting ? (
                  <div className="space-y-2 p-2.5 text-[11px]">
                    <div className="font-medium text-bone">
                      {t("assistant.conversationList.confirmDeleteTitle")}
                    </div>
                    <p className="text-bone-muted">
                      {t("assistant.conversationList.confirmDeleteDesc")}
                    </p>
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        disabled={deleteBusy}
                        onClick={() => setConfirmDeleteId(null)}
                        className="rounded-[2px] border border-rule-strong bg-surface px-2 py-1 text-[10px] text-bone-muted hover:text-bone"
                      >
                        {t("common.cancel")}
                      </button>
                      <button
                        type="button"
                        disabled={deleteBusy}
                        onClick={() => void handleConfirmDelete(conv.id)}
                        className="inline-flex items-center gap-1 rounded-[2px] border border-cinnabar-rule bg-cinnabar px-2 py-1 text-[10px] font-semibold text-on-accent disabled:opacity-45"
                      >
                        {deleteBusy && <Loader2 size={10} className="animate-spin" aria-hidden />}
                        {t("assistant.conversationList.confirmDeleteButton")}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start gap-1.5 px-2.5 py-2">
                    <button
                      type="button"
                      onClick={() => {
                        void selectConversation(conv.id);
                        onSelectComplete?.();
                      }}
                      className="flex min-w-0 flex-1 flex-col items-start gap-1 text-left focus-visible:outline-none"
                    >
                      <div className="flex w-full items-center gap-1.5">
                        {isStreaming ? (
                          <Loader2
                            size={11}
                            className="shrink-0 animate-spin text-cobalt-ink"
                            aria-hidden
                          />
                        ) : (
                          <MessageSquare
                            size={11}
                            className={
                              isSelected ? "shrink-0 text-cobalt-ink" : "shrink-0 text-bone-subtle"
                            }
                            aria-hidden
                          />
                        )}
                        <span className="truncate text-xs font-medium text-bone">
                          {conv.title || t("assistant.conversationList.untitled")}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 pl-4 font-mono text-[10px] text-bone-subtle">
                        <span className="tabular-nums">
                          {formatAssistantRelativeTime(conv.updated_at, t)}
                        </span>
                        {project && (
                          <span className="inline-flex max-w-[110px] items-center gap-1 rounded-[2px] border border-rule bg-void/80 px-1 py-0.5 text-[9px] text-bone-muted">
                            <span
                              className="h-1.5 w-1.5 shrink-0 rounded-[1px]"
                              style={{ backgroundColor: project.color_hex }}
                              aria-hidden
                            />
                            <span className="truncate">{project.name}</span>
                          </span>
                        )}
                      </div>
                    </button>

                    <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteId(null);
                          setRenameDraft(conv.title);
                          setRenamingId(conv.id);
                        }}
                        aria-label={t("assistant.conversationList.rename")}
                        title={t("assistant.conversationList.rename")}
                        className="inline-flex h-6 w-6 items-center justify-center rounded-[2px] text-bone-subtle hover:bg-surface hover:text-bone"
                      >
                        <Pencil size={11} aria-hidden />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRenamingId(null);
                          setConfirmDeleteId(conv.id);
                        }}
                        aria-label={t("assistant.conversationList.delete")}
                        title={t("assistant.conversationList.delete")}
                        className="inline-flex h-6 w-6 items-center justify-center rounded-[2px] text-bone-subtle hover:bg-cinnabar-wash hover:text-cinnabar"
                      >
                        <Trash2 size={11} aria-hidden />
                      </button>
                    </div>
                  </div>
                )}
                  </div>
                );
              })}
          </div>
        )}
      </div>
    </div>
  );
});
