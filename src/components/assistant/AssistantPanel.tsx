import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import {
  ArrowUp,
  Bot,
  FolderUp,
  Globe,
  HardDrive,
  History,
  Layers,
  Loader2,
  Maximize2,
  MessageSquare,
  Minimize2,
  Plus,
  Settings,
  Square,
  X,
} from "lucide-react";
import { GemIcon } from "@/components/icons/GemIcon";
import { ErrorAlert, Select, Skeleton, type SelectOption } from "@/components/ui";
import { isLocalProviderEndpoint } from "@/lib/assistant";
import {
  buildAssistantExamplePrompts,
  selectRecentSourceDocIds,
  type AssistantExamplePrompt,
} from "@/lib/assistantPrompts";
import { backendCall } from "@/lib/backend";
import { staggerStyle } from "@/lib/motion";
import { splitProjects } from "@/lib/projects";
import { fetchSourceDocPath, getCachedSourceDocPath } from "@/lib/sourceDocCache";
import { usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";
import {
  useAssistantStore,
  useMemoryStore,
  useTelemetryStore,
  useUiStore,
} from "@/stores";
import type {
  AssistantAction,
  AssistantMessage,
  AssistantProvider,
  Project,
  ProjectStats,
  Uuid,
} from "@/types/contracts";
import { AssistantActionCard } from "./AssistantActionCard";
import { AssistantConversationsList } from "./AssistantConversationsList";
import { AssistantGroupsList } from "./AssistantGroupsList";
import { AssistantMessageBubble, StreamingTurnBubble } from "./AssistantMessageBubble";

const ALL_SCOPE_VALUE = "__all__";
const EMPTY_ACTIONS: readonly AssistantAction[] = [];

export function AssistantPanel() {
  const { t, i18n } = useTranslation();
  const prefersReducedMotion = usePrefersReducedMotion();
  const scopeLabelId = useId();

  const {
    panelOpen,
    fullScreen,
    activeTab,
    conversationsDrawerOpen,
    draftPrompt,
    draftNonce,
    draftProjectId,
    emptyStateRotation,
    providers,
    activeProviderId,
    providersLoaded,
    conversations,
    activeConversationId,
    messagesByConversation,
    actionsByConversation,
    historyLoadingByConversation,
    chatError,
    pendingNewConversation,
    streamingByKey,
    activeStreamMessageByConversation,
    sendingByConversation,
    cancellingByConversation,
    groupsCount,
    closePanel,
    setFullScreen,
    toggleFullScreen,
    setActiveTab,
    setConversationsDrawerOpen,
    setDraftPrompt,
    setDraftProjectId,
    startNewConversation,
    sendMessage,
    cancelTurn,
    clearChatError,
  } = useAssistantStore(
    useShallow((s) => ({
      panelOpen: s.panelOpen,
      fullScreen: s.fullScreen,
      activeTab: s.activeTab,
      conversationsDrawerOpen: s.conversationsDrawerOpen,
      draftPrompt: s.draftPrompt,
      draftNonce: s.draftNonce,
      draftProjectId: s.draftProjectId,
      emptyStateRotation: s.emptyStateRotation,
      providers: s.providers,
      activeProviderId: s.activeProviderId,
      providersLoaded: s.providersLoaded,
      conversations: s.conversations,
      activeConversationId: s.activeConversationId,
      messagesByConversation: s.messagesByConversation,
      actionsByConversation: s.actionsByConversation,
      historyLoadingByConversation: s.historyLoadingByConversation,
      chatError: s.chatError,
      pendingNewConversation: s.pendingNewConversation,
      streamingByKey: s.streamingByKey,
      activeStreamMessageByConversation: s.activeStreamMessageByConversation,
      sendingByConversation: s.sendingByConversation,
      cancellingByConversation: s.cancellingByConversation,
      groupsCount: s.groups.length,
      closePanel: s.closePanel,
      setFullScreen: s.setFullScreen,
      toggleFullScreen: s.toggleFullScreen,
      setActiveTab: s.setActiveTab,
      setConversationsDrawerOpen: s.setConversationsDrawerOpen,
      setDraftPrompt: s.setDraftPrompt,
      setDraftProjectId: s.setDraftProjectId,
      startNewConversation: s.startNewConversation,
      sendMessage: s.sendMessage,
      cancelTurn: s.cancelTurn,
      clearChatError: s.clearChatError,
    })),
  );

  const { graphNodes, graphProjects } = useMemoryStore(
    useShallow((s) => ({
      graphNodes: s.graph?.nodes,
      graphProjects: s.graph?.projects,
    })),
  );
  const { telemetrySummary, telemetryRecentActivity } = useTelemetryStore(
    useShallow((s) => ({
      telemetrySummary: s.summary,
      telemetryRecentActivity: s.recentActivity,
    })),
  );
  const { openSettingsSection, openToolsTab, acquireFullscreenCover } = useUiStore(
    useShallow((s) => ({
      openSettingsSection: s.openSettingsSection,
      openToolsTab: s.openToolsTab,
      acquireFullscreenCover: s.acquireFullscreenCover,
    })),
  );

  // Inform the 3D scene while full-screen chat covers the viewport
  useEffect(() => {
    if (!panelOpen || !fullScreen) return;
    return acquireFullscreenCover();
  }, [acquireFullscreenCover, fullScreen, panelOpen]);

  const [extraProjectStats, setExtraProjectStats] = useState<ProjectStats[]>([]);
  const [docPathsVersion, setDocPathsVersion] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const messagesScrollRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);

  useEffect(() => {
    if (!panelOpen) return;
    void backendCall("list_projects", { include_archived: false })
      .then((stats) => setExtraProjectStats(stats))
      .catch(() => {});
  }, [panelOpen]);

  // Focus composer & place caret at end when prefilled (e.g. from NodeInspector)
  useEffect(() => {
    if (!panelOpen || activeTab !== "chat") return;
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    const len = el.value.length;
    el.setSelectionRange(len, len);
  }, [draftNonce, panelOpen, activeTab]);

  // Auto-grow composer height up to ~144px
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(144, Math.max(38, el.scrollHeight))}px`;
  }, [draftPrompt, panelOpen, fullScreen]);

  // Escape key behavior: fullScreen -> conversations drawer -> close panel
  useEffect(() => {
    if (!panelOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      if (fullScreen) {
        setFullScreen(false);
      } else if (conversationsDrawerOpen) {
        setConversationsDrawerOpen(false);
      } else {
        closePanel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    closePanel,
    conversationsDrawerOpen,
    fullScreen,
    panelOpen,
    setConversationsDrawerOpen,
    setFullScreen,
  ]);

  const mergedProjectStats = useMemo<ProjectStats[]>(() => {
    const byId = new Map<Uuid, ProjectStats>();
    for (const stat of extraProjectStats) byId.set(stat.project.id, stat);
    for (const stat of graphProjects ?? []) byId.set(stat.project.id, stat);
    return Array.from(byId.values());
  }, [extraProjectStats, graphProjects]);

  const projectMap = useMemo(() => {
    const map = new Map<Uuid, Project>();
    for (const stat of mergedProjectStats) map.set(stat.project.id, stat.project);
    return map;
  }, [mergedProjectStats]);

  const scopeOptions = useMemo<SelectOption<string>[]>(() => {
    const opts: SelectOption<string>[] = [
      { value: ALL_SCOPE_VALUE, label: t("assistant.scopeAll") },
    ];
    const { regular } = splitProjects(mergedProjectStats);
    for (const stat of regular) {
      if (stat.project.is_archived) continue;
      opts.push({ value: stat.project.id, label: stat.project.name });
    }
    return opts;
  }, [mergedProjectStats, t]);

  const providerById = useMemo(() => {
    const map = new Map<Uuid, AssistantProvider>();
    for (const p of providers) map.set(p.id, p);
    return map;
  }, [providers]);

  const activeProvider = activeProviderId ? providerById.get(activeProviderId) ?? null : null;
  const activeProviderIsLocal = activeProvider
    ? isLocalProviderEndpoint(activeProvider.kind, activeProvider.base_url)
    : false;

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeConversationId) ?? null,
    [activeConversationId, conversations],
  );

  const messages: readonly AssistantMessage[] = useMemo(() => {
    if (activeConversationId) {
      return messagesByConversation[activeConversationId] ?? [];
    }
    if (pendingNewConversation) {
      return [
        {
          id: pendingNewConversation.optimisticId,
          conversation_id: "__pending__",
          provider_id: null,
          role: "user",
          content: pendingNewConversation.content,
          status: "done",
          citations: [],
          sent_memory_ids: [],
          sent_board_items: 0,
          error: null,
          created_at: pendingNewConversation.createdAt,
        },
      ];
    }
    return [];
  }, [activeConversationId, messagesByConversation, pendingNewConversation]);

  const conversationActions: readonly AssistantAction[] = useMemo(
    () => (activeConversationId ? actionsByConversation[activeConversationId] ?? [] : []),
    [actionsByConversation, activeConversationId],
  );

  const activeStreamMsgId = activeConversationId
    ? activeStreamMessageByConversation[activeConversationId]
    : undefined;
  const activeStreamTurn =
    activeConversationId && activeStreamMsgId
      ? streamingByKey[`${activeConversationId}:${activeStreamMsgId}`] ?? null
      : null;

  const isStreaming = Boolean(
    (activeConversationId &&
      (sendingByConversation[activeConversationId] || activeStreamTurn !== null)) ||
      (!activeConversationId && pendingNewConversation !== null),
  );
  const isCancelling = Boolean(
    activeConversationId && cancellingByConversation[activeConversationId],
  );
  const isHistoryLoading = Boolean(
    activeConversationId &&
      historyLoadingByConversation[activeConversationId] &&
      messages.length === 0,
  );

  // Partition actions by message_id so every action renders right under its originating message
  const { actionsByMessageId, streamingActions, orphanActions } = useMemo(() => {
    const byMsg = new Map<Uuid, AssistantAction[]>();
    const msgIds = new Set(messages.map((m) => m.id));
    const streamMsgId = activeStreamTurn?.messageId ?? null;
    const forStream: AssistantAction[] = [];
    const orphans: AssistantAction[] = [];

    for (const action of conversationActions) {
      if (streamMsgId && action.message_id === streamMsgId) {
        forStream.push(action);
      } else if (msgIds.has(action.message_id)) {
        const list = byMsg.get(action.message_id) ?? [];
        list.push(action);
        byMsg.set(action.message_id, list);
      } else {
        orphans.push(action);
      }
    }
    return {
      actionsByMessageId: byMsg,
      streamingActions: forStream,
      orphanActions: orphans,
    };
  }, [activeStreamTurn?.messageId, conversationActions, messages]);

  const handleScroll = useCallback(() => {
    const el = messagesScrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distanceFromBottom < 64;
  }, []);

  // Smooth auto-scroll on new messages / streaming chunks when pinned near bottom
  useEffect(() => {
    if (!panelOpen || activeTab !== "chat" || !stickToBottomRef.current) return;
    const el = messagesScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [
    panelOpen,
    activeTab,
    messages.length,
    activeStreamTurn?.text,
    activeStreamTurn?.toolCalls.length,
    activeStreamTurn?.retryingAttempt,
    conversationActions.length,
  ]);

  const effectiveScopeProjectId = activeConversation?.project_id ?? draftProjectId;
  const showingEmptyState =
    panelOpen && activeTab === "chat" && messages.length === 0 && !activeStreamTurn;

  const recentSourceDocIds = useMemo(
    () => selectRecentSourceDocIds(graphNodes, effectiveScopeProjectId, 6),
    [effectiveScopeProjectId, graphNodes],
  );

  // Resolve filenames for the top recent imported documents in scope (cached via sourceDocCache)
  useEffect(() => {
    if (!showingEmptyState || recentSourceDocIds.length === 0) return;
    const uncached = recentSourceDocIds.filter(
      (docId) => getCachedSourceDocPath(docId) === undefined,
    );
    if (uncached.length === 0) return;

    let cancelled = false;
    void Promise.all(uncached.map((docId) => fetchSourceDocPath(docId))).then(() => {
      if (!cancelled) {
        setDocPathsVersion((v) => v + 1);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [recentSourceDocIds, showingEmptyState]);

  const examplePrompts = useMemo<AssistantExamplePrompt[]>(() => {
    // Depend on docPathsVersion so newly resolved source document filenames refresh immediately
    void docPathsVersion;
    const sourceDocPaths = new Map<Uuid, string>();
    for (const docId of recentSourceDocIds) {
      const path = getCachedSourceDocPath(docId);
      if (path) sourceDocPaths.set(docId, path);
    }

    return buildAssistantExamplePrompts({
      nodes: graphNodes ?? [],
      projects: mergedProjectStats,
      sourceDocPaths,
      selectedProjectId: effectiveScopeProjectId,
      telemetrySummary,
      recentActivity: telemetryRecentActivity,
      rotationSeed: Math.max(0, emptyStateRotation),
      t,
      language: i18n.language,
    });
  }, [
    docPathsVersion,
    effectiveScopeProjectId,
    emptyStateRotation,
    graphNodes,
    mergedProjectStats,
    recentSourceDocIds,
    t,
    telemetryRecentActivity,
    telemetrySummary,
  ]);

  const handleOpenSettings = () => {
    if (fullScreen) setFullScreen(false);
    openSettingsSection("assistant");
  };

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? draftPrompt).trim();
    if (!text || isStreaming) return;
    stickToBottomRef.current = true;
    await sendMessage(text);
  };

  const handleExamplePromptClick = (item: AssistantExamplePrompt) => {
    if (item.action.kind === "open_importer") {
      if (fullScreen) setFullScreen(false);
      openToolsTab("importer");
      return;
    }
    if (!activeProvider) {
      setDraftPrompt(item.action.prompt);
      return;
    }
    void handleSend(item.action.prompt);
  };

  if (!panelOpen) {
    return null;
  }

  const chatColumn = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
      {/* Sub-bar in side-panel mode (Chat / Groups tabs + active conversation title) */}
      {!fullScreen && (
        <div className="flex items-center justify-between gap-2 border-b border-rule bg-surface-2/60 px-3 py-1.5">
          <div role="tablist" className="inline-flex rounded-[2px] border border-rule bg-void p-0.5">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "chat"}
              onClick={() => setActiveTab("chat")}
              className={`inline-flex items-center gap-1 rounded-[1px] px-2 py-1 text-[11px] font-medium transition-colors ${
                activeTab === "chat"
                  ? "bg-surface-2 text-bone"
                  : "text-bone-muted hover:text-bone"
              }`}
            >
              <MessageSquare size={11} aria-hidden />
              {t("assistant.tabs.chat")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "groups"}
              onClick={() => setActiveTab("groups")}
              className={`inline-flex items-center gap-1 rounded-[1px] px-2 py-1 text-[11px] font-medium transition-colors ${
                activeTab === "groups"
                  ? "bg-surface-2 text-bone"
                  : "text-bone-muted hover:text-bone"
              }`}
            >
              <Layers size={11} aria-hidden />
              {t("assistant.tabs.groups")}
              {groupsCount > 0 && (
                <span className="rounded-[1px] bg-cobalt-wash px-1 font-mono text-[9px] tabular-nums text-cobalt-ink">
                  {groupsCount}
                </span>
              )}
            </button>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setConversationsDrawerOpen(!conversationsDrawerOpen)}
              aria-expanded={conversationsDrawerOpen}
              title={t("assistant.conversations")}
              className={`inline-flex items-center gap-1 rounded-[2px] border px-2 py-1 text-[11px] font-medium transition-colors ${
                conversationsDrawerOpen
                  ? "border-cobalt-rule bg-cobalt-wash text-cobalt-ink"
                  : "border-rule bg-surface text-bone-muted hover:border-rule-strong hover:text-bone"
              }`}
            >
              <History size={11} aria-hidden />
              <span className="hidden sm:inline">{t("assistant.conversations")}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setConversationsDrawerOpen(false);
                startNewConversation();
              }}
              aria-label={t("assistant.newChat")}
              title={t("assistant.newChat")}
              className="inline-flex h-6 w-6 items-center justify-center rounded-[2px] border border-rule bg-surface text-bone-muted hover:border-cobalt-rule hover:text-cobalt-ink"
            >
              <Plus size={12} aria-hidden />
            </button>
          </div>
        </div>
      )}

      {/* Side-panel collapsible conversation drawer */}
      {!fullScreen && conversationsDrawerOpen ? (
        <div
          className={`${
            prefersReducedMotion ? "" : "cobalt-panel-enter-down"
          } min-h-0 flex-1 overflow-hidden bg-void/40`}
        >
          <AssistantConversationsList
            projectMap={projectMap}
            onSelectComplete={() => setConversationsDrawerOpen(false)}
          />
        </div>
      ) : !fullScreen && activeTab === "groups" ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          <AssistantGroupsList projectMap={projectMap} />
        </div>
      ) : (
        <>
          {/* Conversation title bar if viewing an existing conversation */}
          {activeConversation && (
            <div className="flex items-center justify-between gap-2 border-b border-rule/80 bg-void/50 px-4 py-1.5 text-[11px] text-bone-muted">
              <span className="truncate font-medium text-bone">
                {activeConversation.title || t("assistant.conversationList.untitled")}
              </span>
              {activeConversation.project_id && projectMap.get(activeConversation.project_id) && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-rule bg-surface px-1.5 py-0.5 font-mono text-[9px] text-bone-muted">
                  <span
                    className="h-1.5 w-1.5 rounded-[1px]"
                    style={{
                      backgroundColor: projectMap.get(activeConversation.project_id)!.color_hex,
                    }}
                    aria-hidden
                  />
                  {projectMap.get(activeConversation.project_id)!.name}
                </span>
              )}
            </div>
          )}

          {/* Messages scroll region */}
          <div
            ref={messagesScrollRef}
            onScroll={handleScroll}
            className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
          >
            <div className={fullScreen ? "mx-auto max-w-3xl space-y-4" : "space-y-3.5"}>
              {/* No active provider banner */}
              {providersLoaded && !activeProvider && (
                <div className="space-y-2.5 rounded-[2px] border border-cobalt-rule bg-cobalt-wash/50 p-4 text-xs">
                  <div className="flex items-center gap-2 font-semibold text-bone">
                    <Bot size={15} className="text-cobalt-ink" aria-hidden />
                    <span>{t("assistant.noProviderBannerTitle")}</span>
                  </div>
                  <p className="leading-relaxed text-bone-muted">
                    {t("assistant.noProviderBannerDesc")}
                  </p>
                  <button
                    type="button"
                    onClick={handleOpenSettings}
                    className="inline-flex items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt px-3 py-1.5 text-xs font-semibold text-on-accent hover:bg-cobalt-bright"
                  >
                    <Settings size={12} aria-hidden />
                    {t("assistant.openSettings")}
                  </button>
                </div>
              )}

              <ErrorAlert error={chatError} compact onDismiss={clearChatError} />

              {isHistoryLoading ? (
                <div className="space-y-3">
                  <Skeleton className="ml-auto h-12 w-3/4" />
                  <Skeleton className="h-24 w-11/12" />
                  <Skeleton className="ml-auto h-10 w-2/3" />
                </div>
              ) : messages.length === 0 && !activeStreamTurn ? (
                /* Empty state with example prompts */
                <div className="py-6 text-center">
                  <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-[2px] border border-cobalt-rule bg-cobalt-wash text-cobalt-ink">
                    <GemIcon size={18} aria-hidden />
                  </div>
                  <h3 className="mt-3 text-sm font-semibold text-bone">
                    {t("assistant.emptyState.title")}
                  </h3>
                  <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-bone-muted">
                    {t("assistant.emptyState.subtitle")}
                  </p>

                  {examplePrompts.length > 0 && (
                    <div className="mt-5 space-y-2 text-left">
                      <div className="text-center font-mono text-[10px] uppercase tracking-[0.12em] text-bone-subtle">
                        {t("assistant.emptyState.examplesLabel")}
                      </div>
                      <div className="mx-auto flex max-w-md flex-col gap-1.5">
                        {examplePrompts.map((item, idx) => (
                          <button
                            key={`${item.id}:${emptyStateRotation}`}
                            type="button"
                            style={prefersReducedMotion ? undefined : staggerStyle(idx, 24, 6)}
                            onClick={() => handleExamplePromptClick(item)}
                            className={`${
                              prefersReducedMotion ? "" : "cobalt-stagger-item"
                            } flex items-center justify-between gap-2 rounded-[2px] border border-rule bg-surface-2/80 px-3 py-2 text-left text-xs text-bone transition-colors hover:border-cobalt-rule hover:bg-cobalt-wash/60 hover:text-bone focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none`}
                          >
                            <span className="leading-snug">{item.label}</span>
                            {item.action.kind === "open_importer" ? (
                              <FolderUp
                                size={12}
                                className="shrink-0 text-cobalt-ink opacity-80"
                                aria-hidden
                              />
                            ) : (
                              <ArrowUp
                                size={12}
                                className="shrink-0 rotate-45 text-cobalt-ink opacity-80"
                                aria-hidden
                              />
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  {messages.map((msg) => (
                    <AssistantMessageBubble
                      key={msg.id}
                      message={msg}
                      actions={actionsByMessageId.get(msg.id) ?? EMPTY_ACTIONS}
                      projectMap={projectMap}
                      providerById={providerById}
                    />
                  ))}

                  {activeStreamTurn ? (
                    <StreamingTurnBubble
                      turn={activeStreamTurn}
                      actions={streamingActions}
                      projectMap={projectMap}
                      activeProvider={activeProvider}
                    />
                  ) : isStreaming ? (
                    <div className="flex items-center gap-2 rounded-[2px] border border-cobalt-rule/60 bg-surface-2/80 px-3.5 py-2.5 font-mono text-[11px] text-bone-muted">
                      <Loader2
                        size={12}
                        className={prefersReducedMotion ? "" : "animate-spin text-cobalt-ink"}
                        aria-hidden
                      />
                      <span>{t("assistant.streaming.thinking")}</span>
                    </div>
                  ) : null}

                  {orphanActions.length > 0 && activeConversationId && (
                    <div className="space-y-2">
                      {orphanActions.map((action) => (
                        <AssistantActionCard
                          key={action.id}
                          conversationId={activeConversationId}
                          action={action}
                          projectMap={projectMap}
                        />
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Composer footer */}
          <div className="border-t border-rule bg-surface-2/60 p-3">
            <div className={fullScreen ? "mx-auto max-w-3xl space-y-2" : "space-y-2"}>
              {/* Scope picker for brand new conversations */}
              {activeConversationId === null && scopeOptions.length > 1 && (
                <div className="flex items-center justify-between gap-2">
                  <span
                    id={scopeLabelId}
                    className="font-mono text-[10px] uppercase tracking-[0.1em] text-bone-subtle"
                  >
                    {t("assistant.scopeLabel")}
                  </span>
                  <Select<string>
                    value={draftProjectId ?? ALL_SCOPE_VALUE}
                    options={scopeOptions}
                    size="sm"
                    placement="top"
                    align="right"
                    ariaLabelledBy={scopeLabelId}
                    className="w-44"
                    onChange={(val) =>
                      setDraftProjectId(val === ALL_SCOPE_VALUE ? null : val)
                    }
                  />
                </div>
              )}

              <div className="flex items-end gap-2 rounded-[2px] border border-rule-strong bg-void p-2 focus-within:border-cobalt-ink">
                <textarea
                  ref={textareaRef}
                  rows={1}
                  value={draftPrompt}
                  disabled={!activeProvider && providersLoaded}
                  onChange={(e) => setDraftPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      if (!isStreaming && draftPrompt.trim() && activeProvider) {
                        void handleSend();
                      }
                    }
                  }}
                  placeholder={
                    !activeProvider && providersLoaded
                      ? t("assistant.composer.placeholderNoProvider")
                      : t("assistant.composer.placeholder")
                  }
                  className="max-h-36 min-h-[36px] flex-1 resize-none bg-transparent px-1 py-1 text-xs leading-relaxed text-bone placeholder:text-bone-subtle focus:outline-none disabled:opacity-50"
                />

                {isStreaming && activeConversationId ? (
                  <button
                    type="button"
                    disabled={isCancelling}
                    onClick={() => void cancelTurn(activeConversationId)}
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[2px] border border-cinnabar-rule bg-cinnabar-wash px-2.5 text-xs font-semibold text-cinnabar transition-colors hover:bg-cinnabar hover:text-on-accent disabled:opacity-50"
                  >
                    {isCancelling ? (
                      <Loader2 size={12} className="animate-spin" aria-hidden />
                    ) : (
                      <Square size={11} className="fill-current" aria-hidden />
                    )}
                    <span>
                      {isCancelling
                        ? t("assistant.composer.stopping")
                        : t("assistant.composer.stop")}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!activeProvider || !draftPrompt.trim() || isStreaming}
                    onClick={() => void handleSend()}
                    aria-label={t("assistant.composer.send")}
                    title={t("assistant.composer.send")}
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[2px] border border-cobalt-rule bg-cobalt text-on-accent transition-colors hover:bg-cobalt-bright focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none disabled:opacity-40"
                  >
                    <ArrowUp size={14} aria-hidden />
                  </button>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-bone-subtle">
                <span className="truncate">{t("assistant.composer.hint")}</span>
                {activeProvider && (
                  <button
                    type="button"
                    onClick={handleOpenSettings}
                    className="inline-flex shrink-0 items-center gap-1 text-bone-muted hover:text-cobalt-ink"
                  >
                    {activeProviderIsLocal ? (
                      <HardDrive size={10} className="text-verdigris" aria-hidden />
                    ) : (
                      <Globe size={10} className="text-bone-subtle" aria-hidden />
                    )}
                    <span className="max-w-[140px] truncate">{activeProvider.model}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );

  // Header shared between docked panel and full-screen overlay
  const panelHeader = (
    <header className="flex shrink-0 items-center justify-between gap-2 border-b border-rule bg-surface px-4 py-2.5">
      <div className="flex min-w-0 items-center gap-2">
        <GemIcon size={14} className="shrink-0 text-cobalt-ink" aria-hidden />
        <h2 className="truncate text-sm font-semibold tracking-tight text-bone">
          {t("assistant.title")}
        </h2>
        {activeProvider && (
          <button
            type="button"
            onClick={handleOpenSettings}
            title={t("assistant.openSettings")}
            className="inline-flex max-w-[160px] items-center gap-1 rounded-[2px] border border-rule bg-void px-1.5 py-0.5 font-mono text-[10px] text-bone-muted transition-colors hover:border-cobalt-rule hover:text-bone"
          >
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                activeProviderIsLocal ? "bg-verdigris" : "bg-cobalt-ink"
              }`}
            />
            <span className="truncate">{activeProvider.name}</span>
          </button>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={handleOpenSettings}
          aria-label={t("assistant.openSettings")}
          title={t("assistant.openSettings")}
          className="inline-flex h-7 w-7 items-center justify-center rounded-[2px] border border-transparent text-bone-muted hover:border-rule hover:bg-surface-2 hover:text-bone focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
        >
          <Settings size={13} aria-hidden />
        </button>
        <button
          type="button"
          onClick={toggleFullScreen}
          aria-label={
            fullScreen ? t("assistant.collapseSidePanel") : t("assistant.expandFullScreen")
          }
          title={fullScreen ? t("assistant.collapseSidePanel") : t("assistant.expandFullScreen")}
          className="inline-flex h-7 w-7 items-center justify-center rounded-[2px] border border-transparent text-bone-muted hover:border-rule hover:bg-surface-2 hover:text-bone focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
        >
          {fullScreen ? (
            <Minimize2 size={13} aria-hidden />
          ) : (
            <Maximize2 size={13} aria-hidden />
          )}
        </button>
        <button
          type="button"
          onClick={closePanel}
          aria-label={t("common.close")}
          title={t("common.close")}
          className="inline-flex h-7 w-7 items-center justify-center rounded-[2px] border border-transparent text-bone-muted hover:border-rule hover:bg-surface-2 hover:text-bone focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
        >
          <X size={14} aria-hidden />
        </button>
      </div>
    </header>
  );

  // Full-screen mode: clean two-column workspace (Conversations/Groups sidebar + Chat column)
  if (fullScreen) {
    return (
      <section
        id="cobalt-assistant-panel"
        aria-label={t("assistant.title")}
        className={`${
          prefersReducedMotion ? "" : "cobalt-view-fade"
        } fixed inset-0 z-50 flex flex-col bg-void text-bone`}
      >
        {panelHeader}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <aside className="flex w-72 shrink-0 flex-col border-r border-rule bg-sidebar">
            <div className="grid grid-cols-2 border-b border-rule bg-surface-2/60 p-1">
              <button
                type="button"
                onClick={() => setActiveTab("chat")}
                className={`inline-flex items-center justify-center gap-1.5 rounded-[2px] py-1.5 text-xs font-medium transition-colors ${
                  activeTab === "chat"
                    ? "bg-surface text-bone shadow-[inset_0_0_0_1px_var(--color-rule-strong)]"
                    : "text-bone-muted hover:text-bone"
                }`}
              >
                <MessageSquare size={12} aria-hidden />
                {t("assistant.tabs.chat")}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("groups")}
                className={`inline-flex items-center justify-center gap-1.5 rounded-[2px] py-1.5 text-xs font-medium transition-colors ${
                  activeTab === "groups"
                    ? "bg-surface text-bone shadow-[inset_0_0_0_1px_var(--color-rule-strong)]"
                    : "text-bone-muted hover:text-bone"
                }`}
              >
                <Layers size={12} aria-hidden />
                {t("assistant.tabs.groups")}
                {groupsCount > 0 && (
                  <span className="rounded-[2px] bg-cobalt-wash px-1 font-mono text-[9px] tabular-nums text-cobalt-ink">
                    {groupsCount}
                  </span>
                )}
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-hidden">
              {activeTab === "groups" ? (
                <AssistantGroupsList projectMap={projectMap} />
              ) : (
                <AssistantConversationsList projectMap={projectMap} />
              )}
            </div>
          </aside>

          {chatColumn}
        </div>
      </section>
    );
  }

  // Right-side docked panel mode
  return (
    <aside
      id="cobalt-assistant-panel"
      aria-label={t("assistant.title")}
      className={`${
        prefersReducedMotion ? "" : "cobalt-drawer-enter-right"
      } flex h-full w-96 max-w-[calc(100vw-3rem)] shrink-0 flex-col border-l border-rule-strong bg-surface text-bone sm:w-[440px]`}
    >
      {panelHeader}
      {chatColumn}
    </aside>
  );
}
