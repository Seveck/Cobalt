import type { UnlistenFn } from "@tauri-apps/api/event";
import { create } from "zustand";
import i18n from "@/i18n";
import {
  buildAskMemoryPrompt,
  resolveGraphActionMemoryIds,
  resolveGroupMemoryIds,
} from "@/lib/assistant";
import { backendCall, backendOn } from "@/lib/backend";
import { focusNodes } from "@/lib/focusNodes";
import { toStoreDisplayError, type DisplayError } from "@/lib/friendlyError";
import { useFiltersStore } from "@/stores/filters";
import { useMemoryStore } from "@/stores/memory";
import { useProposalsStore } from "@/stores/proposals";
import { useThemeStore } from "@/stores/theme";
import { useUiStore } from "@/stores/ui";
import type {
  AssistantAction,
  AssistantCitation,
  AssistantConversation,
  AssistantDelta,
  AssistantGraphAction,
  AssistantGroup,
  AssistantMessage,
  AssistantProvider,
  AssistantProviders,
  Memory,
  SaveProviderArgs,
  Uuid,
} from "@/types/contracts";

export type AssistantPanelTab = "chat" | "groups";

export interface StreamingToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface StreamingTurn {
  conversationId: Uuid;
  messageId: Uuid;
  text: string;
  toolCalls: StreamingToolCall[];
  citations: AssistantCitation[];
  actions: AssistantAction[];
  retryingAttempt: number | null;
  startedAt: string;
}

export interface PendingNewConversation {
  optimisticId: string;
  content: string;
  projectId: Uuid | null;
  createdAt: string;
}

export interface AssistantState {
  // Panel & composer UI state
  panelOpen: boolean;
  fullScreen: boolean;
  activeTab: AssistantPanelTab;
  conversationsDrawerOpen: boolean;
  draftPrompt: string;
  draftNonce: number;
  draftProjectId: Uuid | null;
  emptyStateRotation: number;

  // Providers
  providers: AssistantProvider[];
  activeProviderId: Uuid | null;
  providersLoading: boolean;
  providersLoaded: boolean;
  providersError: DisplayError | null;
  providerModelsById: Record<Uuid, string[]>;

  // Conversations & histories
  conversations: AssistantConversation[];
  conversationsLoading: boolean;
  activeConversationId: Uuid | null;
  messagesByConversation: Record<Uuid, AssistantMessage[]>;
  actionsByConversation: Record<Uuid, AssistantAction[]>;
  historyLoadingByConversation: Record<Uuid, boolean>;
  chatError: DisplayError | null;

  // Streaming state grouped by conversation_id / message_id
  pendingNewConversation: PendingNewConversation | null;
  streamingByKey: Record<string, StreamingTurn>;
  activeStreamMessageByConversation: Record<Uuid, Uuid>;
  sendingByConversation: Record<Uuid, boolean>;
  cancellingByConversation: Record<Uuid, boolean>;

  // Action mutations (confirm / reject / undo)
  actionBusyById: Record<Uuid, "confirm" | "reject" | "undo">;
  actionErrorById: Record<Uuid, DisplayError>;

  // Saved groups
  groups: AssistantGroup[];
  groupsLoading: boolean;
  groupsError: DisplayError | null;
  openingGroupId: Uuid | null;

  // Panel controls
  openPanel: (options?: { fullScreen?: boolean; tab?: AssistantPanelTab }) => void;
  closePanel: () => void;
  togglePanel: () => void;
  setFullScreen: (fullScreen: boolean) => void;
  toggleFullScreen: () => void;
  setActiveTab: (tab: AssistantPanelTab) => void;
  setConversationsDrawerOpen: (open: boolean) => void;
  setDraftPrompt: (prompt: string) => void;
  setDraftProjectId: (projectId: Uuid | null) => void;
  askAboutMemory: (memory: Memory) => void;
  clearChatError: () => void;
  clearProvidersError: () => void;

  // Provider IPC
  loadProviders: () => Promise<AssistantProviders | null>;
  saveProvider: (args: SaveProviderArgs) => Promise<AssistantProvider | null>;
  deleteProvider: (id: Uuid, replacementActiveId?: Uuid | null) => Promise<boolean>;
  setProviderKey: (id: Uuid, key: string | null) => Promise<boolean>;
  testProvider: (
    id: Uuid,
    options?: { signal?: AbortSignal; timeoutMs?: number; model?: string | null },
  ) => Promise<{ ok: boolean; error: DisplayError | null; cancelled?: boolean }>;
  listProviderModels: (
    id: Uuid,
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ) => Promise<{ models: string[]; error: DisplayError | null; cancelled?: boolean }>;

  // Conversations & chat IPC
  loadConversations: () => Promise<AssistantConversation[]>;
  selectConversation: (id: Uuid | null) => Promise<void>;
  startNewConversation: (projectId?: Uuid | null) => void;
  renameConversation: (id: Uuid, title: string) => Promise<boolean>;
  deleteConversation: (id: Uuid) => Promise<boolean>;
  sendMessage: (content: string) => Promise<boolean>;
  cancelTurn: (conversationId: Uuid) => Promise<void>;

  // Pending / executed action IPC
  confirmAction: (conversationId: Uuid, actionId: Uuid) => Promise<AssistantAction | null>;
  rejectAction: (conversationId: Uuid, actionId: Uuid) => Promise<AssistantAction | null>;
  undoAction: (conversationId: Uuid, actionId: Uuid) => Promise<AssistantAction | null>;
  clearActionError: (actionId: Uuid) => void;

  // Saved groups IPC
  loadGroups: () => Promise<AssistantGroup[]>;
  openGroupIn3D: (group: AssistantGroup) => Promise<void>;

  // Event lifecycle
  subscribeEvents: () => Promise<() => void>;
}

function streamKey(conversationId: Uuid, messageId: Uuid): string {
  return `${conversationId}:${messageId}`;
}

function upsertMessage(
  list: readonly AssistantMessage[],
  incoming: AssistantMessage,
): AssistantMessage[] {
  const idx = list.findIndex((m) => m.id === incoming.id);
  if (idx >= 0) {
    const next = list.slice();
    next[idx] = incoming;
    return next;
  }
  return [...list, incoming];
}

function upsertAction(
  list: readonly AssistantAction[],
  incoming: AssistantAction,
): AssistantAction[] {
  const idx = list.findIndex((a) => a.id === incoming.id);
  if (idx >= 0) {
    const next = list.slice();
    next[idx] = incoming;
    return next;
  }
  return [...list, incoming];
}

function mergeCitations(
  existing: readonly AssistantCitation[],
  incoming: readonly AssistantCitation[],
): AssistantCitation[] {
  if (incoming.length === 0) return existing.slice();
  const byId = new Map<Uuid, AssistantCitation>();
  for (const item of existing) {
    byId.set(item.memory_id.toLowerCase(), item);
  }
  for (const item of incoming) {
    byId.set(item.memory_id.toLowerCase(), item);
  }
  return Array.from(byId.values());
}

/** Track recently finished message IDs so late `assistant_send` resolutions never resurrect a stream. */
const terminatedMessageIds = new Set<string>();
function markTerminated(conversationId: Uuid, messageId: Uuid): void {
  const key = streamKey(conversationId, messageId);
  terminatedMessageIds.add(key);
  if (terminatedMessageIds.size > 200) {
    const first = terminatedMessageIds.values().next().value;
    if (first) terminatedMessageIds.delete(first);
  }
}

let optimisticCounter = 0;
let eventSubscriptionPromise: Promise<void> | null = null;
let unlistenDelta: UnlistenFn | null = null;
let unlistenGraphAction: UnlistenFn | null = null;
let subscriberRefCount = 0;

const MAX_CACHED_CONVERSATIONS = 10;
const conversationLruOrder: Uuid[] = [];

function touchConversationLru(id: Uuid): void {
  const idx = conversationLruOrder.indexOf(id);
  if (idx >= 0) {
    conversationLruOrder.splice(idx, 1);
  }
  conversationLruOrder.push(id);
}

function pruneConversationCaches(
  messagesByConversation: Record<Uuid, AssistantMessage[]>,
  actionsByConversation: Record<Uuid, AssistantAction[]>,
  protectedIds: ReadonlySet<Uuid>,
): {
  messagesByConversation: Record<Uuid, AssistantMessage[]>;
  actionsByConversation: Record<Uuid, AssistantAction[]>;
} {
  const cachedIds = Object.keys(messagesByConversation);
  if (cachedIds.length <= MAX_CACHED_CONVERSATIONS) {
    return { messagesByConversation, actionsByConversation };
  }

  let nextMessages = messagesByConversation;
  let nextActions = actionsByConversation;
  let cloned = false;

  const ensureCloned = () => {
    if (!cloned) {
      nextMessages = { ...messagesByConversation };
      nextActions = { ...actionsByConversation };
      cloned = true;
    }
  };

  let remaining = cachedIds.length;
  for (let i = 0; i < conversationLruOrder.length && remaining > MAX_CACHED_CONVERSATIONS; ) {
    const candidate = conversationLruOrder[i]!;
    if (protectedIds.has(candidate)) {
      i += 1;
      continue;
    }
    conversationLruOrder.splice(i, 1);
    if (candidate in nextMessages || candidate in nextActions) {
      ensureCloned();
      delete nextMessages[candidate];
      delete nextActions[candidate];
      remaining -= 1;
    }
  }

  return { messagesByConversation: nextMessages, actionsByConversation: nextActions };
}

interface PendingTextChunk {
  conversationId: Uuid;
  messageId: Uuid;
  text: string;
}

const pendingTextDeltas = new Map<string, PendingTextChunk>();
let textDeltaRafId = 0;

function flushPendingTextDeltas(): void {
  if (textDeltaRafId !== 0) {
    window.cancelAnimationFrame(textDeltaRafId);
    textDeltaRafId = 0;
  }
  if (pendingTextDeltas.size === 0) return;

  const chunks = Array.from(pendingTextDeltas.entries());
  pendingTextDeltas.clear();

  useAssistantStore.setState((state) => {
    let activeConversationId = state.activeConversationId;
    let pendingNewConversation = state.pendingNewConversation;
    let messagesByConversation = state.messagesByConversation;
    const streamingByKey = { ...state.streamingByKey };
    const activeStreamMessageByConversation = { ...state.activeStreamMessageByConversation };
    const sendingByConversation = { ...state.sendingByConversation };

    for (const [key, chunk] of chunks) {
      if (pendingNewConversation !== null && activeConversationId === null) {
        const existingMsgs = messagesByConversation[chunk.conversationId] ?? [];
        if (existingMsgs.length === 0) {
          messagesByConversation = {
            ...messagesByConversation,
            [chunk.conversationId]: [
              {
                id: pendingNewConversation.optimisticId,
                conversation_id: chunk.conversationId,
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
            ],
          };
        }
        activeConversationId = chunk.conversationId;
        pendingNewConversation = null;
      }

      const turn = streamingByKey[key] ?? {
        conversationId: chunk.conversationId,
        messageId: chunk.messageId,
        text: "",
        toolCalls: [],
        citations: [],
        actions: [],
        retryingAttempt: null,
        startedAt: new Date().toISOString(),
      };

      streamingByKey[key] = {
        ...turn,
        text: turn.text + chunk.text,
        retryingAttempt: null,
      };
      activeStreamMessageByConversation[chunk.conversationId] = chunk.messageId;
      sendingByConversation[chunk.conversationId] = true;
    }

    return {
      activeConversationId,
      pendingNewConversation,
      messagesByConversation,
      streamingByKey,
      activeStreamMessageByConversation,
      sendingByConversation,
    };
  });
}

function handleAssistantDelta(delta: AssistantDelta): void {
  const key = streamKey(delta.conversation_id, delta.message_id);

  // Coalesce high-frequency streaming text chunks to animation frames so React + Markdown
  // only re-render once per display frame instead of once per LLM token.
  if (delta.kind === "text") {
    const existing = pendingTextDeltas.get(key);
    if (existing) {
      existing.text += delta.text;
    } else {
      pendingTextDeltas.set(key, {
        conversationId: delta.conversation_id,
        messageId: delta.message_id,
        text: delta.text,
      });
    }
    if (textDeltaRafId === 0) {
      textDeltaRafId = window.requestAnimationFrame(() => {
        textDeltaRafId = 0;
        flushPendingTextDeltas();
      });
    }
    return;
  }

  // Flush any buffered text first so tool calls / citations / terminal deltas stay strictly ordered
  if (pendingTextDeltas.size > 0) {
    flushPendingTextDeltas();
  }

  useAssistantStore.setState((state) => {
    let activeConversationId = state.activeConversationId;
    let pendingNewConversation = state.pendingNewConversation;
    const messagesByConversation = { ...state.messagesByConversation };
    const actionsByConversation = { ...state.actionsByConversation };
    const streamingByKey = { ...state.streamingByKey };
    const activeStreamMessageByConversation = { ...state.activeStreamMessageByConversation };
    const sendingByConversation = { ...state.sendingByConversation };
    const cancellingByConversation = { ...state.cancellingByConversation };

    // Bind an in-flight brand new conversation as soon as its first delta arrives
    if (pendingNewConversation !== null && activeConversationId === null) {
      const existingMsgs = messagesByConversation[delta.conversation_id] ?? [];
      if (existingMsgs.length === 0) {
        messagesByConversation[delta.conversation_id] = [
          {
            id: pendingNewConversation.optimisticId,
            conversation_id: delta.conversation_id,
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
      activeConversationId = delta.conversation_id;
      pendingNewConversation = null;
    }

    const ensureTurn = (): StreamingTurn =>
      streamingByKey[key] ?? {
        conversationId: delta.conversation_id,
        messageId: delta.message_id,
        text: "",
        toolCalls: [],
        citations: [],
        actions: [],
        retryingAttempt: null,
        startedAt: new Date().toISOString(),
      };

    if (delta.kind === "retrying") {
      const turn = ensureTurn();
      streamingByKey[key] = {
        ...turn,
        retryingAttempt: Math.max(1, Math.trunc(delta.attempt)),
      };
      activeStreamMessageByConversation[delta.conversation_id] = delta.message_id;
      sendingByConversation[delta.conversation_id] = true;
    } else if (delta.kind === "tool_call") {
      const turn = ensureTurn();
      const exists = turn.toolCalls.some((tc) => tc.id === delta.id);
      const nextCalls = exists
        ? turn.toolCalls
        : [
            ...turn.toolCalls,
            { id: delta.id, name: delta.name, arguments: delta.arguments },
          ];
      streamingByKey[key] = {
        ...turn,
        toolCalls: nextCalls,
        retryingAttempt: null,
      };
      activeStreamMessageByConversation[delta.conversation_id] = delta.message_id;
      sendingByConversation[delta.conversation_id] = true;
    } else if (delta.kind === "citations") {
      const turn = ensureTurn();
      streamingByKey[key] = {
        ...turn,
        citations: mergeCitations(turn.citations, delta.citations),
        retryingAttempt: null,
      };
      activeStreamMessageByConversation[delta.conversation_id] = delta.message_id;
      sendingByConversation[delta.conversation_id] = true;
    } else if (delta.kind === "pending_action") {
      const turn = ensureTurn();
      streamingByKey[key] = {
        ...turn,
        actions: upsertAction(turn.actions, delta.action),
        retryingAttempt: null,
      };
      actionsByConversation[delta.conversation_id] = upsertAction(
        actionsByConversation[delta.conversation_id] ?? [],
        delta.action,
      );
      activeStreamMessageByConversation[delta.conversation_id] = delta.message_id;
      sendingByConversation[delta.conversation_id] = true;
    } else if (delta.kind === "done" || delta.kind === "error") {
      markTerminated(delta.conversation_id, delta.message_id);
      const prevMsgs = messagesByConversation[delta.conversation_id] ?? [];
      messagesByConversation[delta.conversation_id] = upsertMessage(prevMsgs, delta.message);
      delete streamingByKey[key];
      if (activeStreamMessageByConversation[delta.conversation_id] === delta.message_id) {
        delete activeStreamMessageByConversation[delta.conversation_id];
      }
      delete sendingByConversation[delta.conversation_id];
      delete cancellingByConversation[delta.conversation_id];
    }

    return {
      activeConversationId,
      pendingNewConversation,
      messagesByConversation,
      actionsByConversation,
      streamingByKey,
      activeStreamMessageByConversation,
      sendingByConversation,
      cancellingByConversation,
    };
  });

  if (delta.kind === "done" || delta.kind === "error") {
    // Refresh conversation list (for updated_at / title) and reconcile persisted history quietly
    void useAssistantStore.getState().loadConversations();
    void backendCall("assistant_get_conversation", { id: delta.conversation_id })
      .then((history) => {
        useAssistantStore.setState((state) => ({
          messagesByConversation: {
            ...state.messagesByConversation,
            [delta.conversation_id]: history.messages,
          },
          actionsByConversation: {
            ...state.actionsByConversation,
            [delta.conversation_id]: history.actions,
          },
        }));
      })
      .catch(() => {
        // Authoritative message from terminal delta is already stored.
      });
  }
}

async function handleAssistantGraphAction(payload: AssistantGraphAction): Promise<void> {
  const graphNodes = useMemoryStore.getState().graph?.nodes;
  const resolvedIds = await resolveGraphActionMemoryIds(payload, graphNodes);

  // Drop out of full-screen chat so the user immediately sees the 3D graph respond
  if (useAssistantStore.getState().fullScreen) {
    useAssistantStore.setState({ fullScreen: false });
  }

  if (resolvedIds.length > 0) {
    const filterTitle = payload.mode === "filter" ? payload.query?.trim() || undefined : undefined;
    focusNodes(resolvedIds, {
      mode: payload.mode,
      navigate: true,
      moveCamera: payload.mode !== "highlight",
      select: payload.mode === "focus" && resolvedIds.length === 1,
      title: filterTitle,
    });
    return;
  }

  if (payload.project_id) {
    useUiStore.getState().setActiveNav("brain");
    useFiltersStore.getState().setSolo({
      dimension: "project",
      value: payload.project_id,
    });
  }
}

async function ensureEventSubscriptions(): Promise<void> {
  if (eventSubscriptionPromise) {
    return eventSubscriptionPromise;
  }
  eventSubscriptionPromise = (async () => {
    const [offDelta, offGraph] = await Promise.all([
      backendOn("cobalt://assistant-delta", handleAssistantDelta),
      backendOn("cobalt://assistant-graph-action", (payload) => {
        void handleAssistantGraphAction(payload);
      }),
    ]);
    unlistenDelta = offDelta;
    unlistenGraphAction = offGraph;
  })().catch((err) => {
    eventSubscriptionPromise = null;
    throw err;
  });
  return eventSubscriptionPromise;
}

const DEFAULT_PROVIDER_TEST_TIMEOUT_MS = 30_000;
const DEFAULT_PROVIDER_MODELS_TIMEOUT_MS = 25_000;

type RaceOutcome<T> =
  | { status: "ok"; value: T }
  | { status: "cancelled" }
  | { status: "timeout"; timeoutMs: number }
  | { status: "error"; error: unknown };

function raceWithAbortAndTimeout<T>(
  work: () => Promise<T>,
  options?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<RaceOutcome<T>> {
  const signal = options?.signal;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_PROVIDER_TEST_TIMEOUT_MS;

  if (signal?.aborted) {
    return Promise.resolve({ status: "cancelled" });
  }

  return new Promise<RaceOutcome<T>>((resolve) => {
    let settled = false;
    let timerId: number | null = null;

    const cleanup = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
    };

    const finish = (outcome: RaceOutcome<T>) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(outcome);
    };

    const onAbort = () => {
      finish({ status: "cancelled" });
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    if (timeoutMs > 0) {
      timerId = window.setTimeout(() => {
        finish({ status: "timeout", timeoutMs });
      }, timeoutMs);
    }

    let promise: Promise<T>;
    try {
      promise = work();
    } catch (syncErr: unknown) {
      finish({ status: "error", error: syncErr });
      return;
    }

    promise.then(
      (value) => finish({ status: "ok", value }),
      (error: unknown) => finish({ status: "error", error }),
    );
  });
}

export const useAssistantStore = create<AssistantState>((set, get) => ({
  panelOpen: false,
  fullScreen: false,
  activeTab: "chat",
  conversationsDrawerOpen: false,
  draftPrompt: "",
  draftNonce: 0,
  draftProjectId: null,
  emptyStateRotation: -1,

  providers: [],
  activeProviderId: null,
  providersLoading: false,
  providersLoaded: false,
  providersError: null,
  providerModelsById: {},

  conversations: [],
  conversationsLoading: false,
  activeConversationId: null,
  messagesByConversation: {},
  actionsByConversation: {},
  historyLoadingByConversation: {},
  chatError: null,

  pendingNewConversation: null,
  streamingByKey: {},
  activeStreamMessageByConversation: {},
  sendingByConversation: {},
  cancellingByConversation: {},

  actionBusyById: {},
  actionErrorById: {},

  groups: [],
  groupsLoading: false,
  groupsError: null,
  openingGroupId: null,

  openPanel: (options) => {
    // Close Proposals side drawer so two wide right drawers do not crush the 3D view
    if (useProposalsStore.getState().open) {
      useProposalsStore.getState().closePanel();
    }
    set((state) => ({
      panelOpen: true,
      fullScreen: options?.fullScreen ?? state.fullScreen,
      activeTab: options?.tab ?? state.activeTab,
      emptyStateRotation: state.panelOpen
        ? state.emptyStateRotation
        : state.emptyStateRotation + 1,
    }));
    const current = get();
    if (!current.providersLoaded && !current.providersLoading) {
      void current.loadProviders();
    }
    void current.loadConversations();
    void current.loadGroups();
  },

  closePanel: () => set({ panelOpen: false, fullScreen: false }),

  togglePanel: () => {
    if (get().panelOpen) {
      get().closePanel();
    } else {
      get().openPanel();
    }
  },

  setFullScreen: (fullScreen) => set({ fullScreen }),
  toggleFullScreen: () => set((state) => ({ fullScreen: !state.fullScreen })),
  setActiveTab: (activeTab) => {
    set({ activeTab });
    if (activeTab === "groups") {
      void get().loadGroups();
    }
  },
  setConversationsDrawerOpen: (conversationsDrawerOpen) => set({ conversationsDrawerOpen }),
  setDraftPrompt: (draftPrompt) => set({ draftPrompt }),
  setDraftProjectId: (draftProjectId) => set({ draftProjectId }),

  askAboutMemory: (memory) => {
    const prompt = buildAskMemoryPrompt(memory, i18n.t.bind(i18n));
    if (useProposalsStore.getState().open) {
      useProposalsStore.getState().closePanel();
    }
    set((state) => ({
      panelOpen: true,
      activeTab: "chat",
      conversationsDrawerOpen: false,
      draftPrompt: prompt,
      draftNonce: state.draftNonce + 1,
      draftProjectId: state.activeConversationId === null ? memory.project_id : state.draftProjectId,
    }));
    const current = get();
    if (!current.providersLoaded && !current.providersLoading) {
      void current.loadProviders();
    }
    void current.loadConversations();
  },

  clearChatError: () => set({ chatError: null }),
  clearProvidersError: () => set({ providersError: null }),

  loadProviders: async () => {
    set({ providersLoading: true, providersError: null });
    try {
      const res = await backendCall("list_providers");
      set({
        providers: res.providers,
        activeProviderId: res.active_provider_id,
        providersLoading: false,
        providersLoaded: true,
      });
      return res;
    } catch (err: unknown) {
      set({
        providersLoading: false,
        providersLoaded: true,
        providersError: toStoreDisplayError(err, "list_providers"),
      });
      return null;
    }
  },

  saveProvider: async (args) => {
    set({ providersError: null });
    try {
      const saved = await backendCall("save_provider", args);
      await get().loadProviders();
      return saved;
    } catch (err: unknown) {
      set({ providersError: toStoreDisplayError(err, "save_provider") });
      return null;
    }
  },

  deleteProvider: async (id, replacementActiveId) => {
    set({ providersError: null });
    try {
      const replacement =
        replacementActiveId && replacementActiveId !== id
          ? get().providers.find((p) => p.id === replacementActiveId) ?? null
          : null;

      await backendCall("delete_provider", { id });
      set((state) => {
        if (!(id in state.providerModelsById)) return state;
        const nextModels = { ...state.providerModelsById };
        delete nextModels[id];
        return { providerModelsById: nextModels };
      });

      if (replacement) {
        await backendCall("save_provider", {
          id: replacement.id,
          name: replacement.name,
          kind: replacement.kind,
          base_url: replacement.base_url,
          model: replacement.model,
          activate: true,
        });
      }

      await get().loadProviders();
      return true;
    } catch (err: unknown) {
      set({ providersError: toStoreDisplayError(err, "delete_provider") });
      await get().loadProviders();
      return false;
    }
  },

  setProviderKey: async (id, key) => {
    set({ providersError: null });
    try {
      await backendCall("set_provider_key", { id, key });
      await get().loadProviders();
      return true;
    } catch (err: unknown) {
      set({ providersError: toStoreDisplayError(err, "set_provider_key") });
      return false;
    }
  },

  testProvider: async (id, options) => {
    const providerModel =
      options?.model ?? get().providers.find((p) => p.id === id)?.model ?? null;
    const outcome = await raceWithAbortAndTimeout(
      () => backendCall("test_provider", { id }),
      {
        signal: options?.signal,
        timeoutMs: options?.timeoutMs ?? DEFAULT_PROVIDER_TEST_TIMEOUT_MS,
      },
    );

    if (outcome.status === "ok") {
      return { ok: true, error: null };
    }
    if (outcome.status === "cancelled") {
      return { ok: false, error: null, cancelled: true };
    }
    if (outcome.status === "timeout") {
      const secs = Math.round(outcome.timeoutMs / 1000);
      return {
        ok: false,
        error: toStoreDisplayError(
          new Error(`timeout: test_provider did not respond within ${secs}s`),
          { command: "test_provider", model: providerModel },
        ),
      };
    }
    return {
      ok: false,
      error: toStoreDisplayError(outcome.error, {
        command: "test_provider",
        model: providerModel,
      }),
    };
  },

  listProviderModels: async (id, options) => {
    const outcome = await raceWithAbortAndTimeout(
      () => backendCall("list_provider_models", { id }),
      {
        signal: options?.signal,
        timeoutMs: options?.timeoutMs ?? DEFAULT_PROVIDER_MODELS_TIMEOUT_MS,
      },
    );

    if (outcome.status === "ok") {
      const models = outcome.value;
      set((state) => ({
        providerModelsById: {
          ...state.providerModelsById,
          [id]: models,
        },
      }));
      return { models, error: null };
    }
    if (outcome.status === "cancelled") {
      return { models: get().providerModelsById[id] ?? [], error: null, cancelled: true };
    }
    if (outcome.status === "timeout") {
      const secs = Math.round(outcome.timeoutMs / 1000);
      return {
        models: get().providerModelsById[id] ?? [],
        error: toStoreDisplayError(
          new Error(`timeout: list_provider_models did not respond within ${secs}s`),
          { command: "list_provider_models" },
        ),
      };
    }
    return {
      models: get().providerModelsById[id] ?? [],
      error: toStoreDisplayError(outcome.error, { command: "list_provider_models" }),
    };
  },

  loadConversations: async () => {
    set({ conversationsLoading: true });
    try {
      const conversations = await backendCall("assistant_list_conversations");
      set({ conversations, conversationsLoading: false });
      return conversations;
    } catch (err: unknown) {
      set({
        conversationsLoading: false,
        chatError: toStoreDisplayError(err, "assistant_list_conversations"),
      });
      return [];
    }
  },

  selectConversation: async (id) => {
    set({
      activeConversationId: id,
      chatError: null,
      activeTab: "chat",
    });
    if (!id) return;

    set((state) => ({
      historyLoadingByConversation: {
        ...state.historyLoadingByConversation,
        [id]: true,
      },
    }));
    try {
      const history = await backendCall("assistant_get_conversation", { id });
      touchConversationLru(id);
      set((state) => {
        const protectedIds = new Set<Uuid>();
        if (state.activeConversationId) protectedIds.add(state.activeConversationId);
        protectedIds.add(id);
        for (const convId of Object.keys(state.sendingByConversation)) {
          protectedIds.add(convId);
        }
        for (const convId of Object.keys(state.activeStreamMessageByConversation)) {
          protectedIds.add(convId);
        }
        const pruned = pruneConversationCaches(
          {
            ...state.messagesByConversation,
            [id]: history.messages,
          },
          {
            ...state.actionsByConversation,
            [id]: history.actions,
          },
          protectedIds,
        );
        return {
          messagesByConversation: pruned.messagesByConversation,
          actionsByConversation: pruned.actionsByConversation,
          historyLoadingByConversation: {
            ...state.historyLoadingByConversation,
            [id]: false,
          },
        };
      });
    } catch (err: unknown) {
      set((state) => ({
        historyLoadingByConversation: {
          ...state.historyLoadingByConversation,
          [id]: false,
        },
        chatError: toStoreDisplayError(err, "assistant_get_conversation"),
      }));
    }
  },

  startNewConversation: (projectId) => {
    set((state) => ({
      activeConversationId: null,
      activeTab: "chat",
      chatError: null,
      draftProjectId: projectId !== undefined ? projectId : state.draftProjectId,
      draftNonce: state.draftNonce + 1,
      emptyStateRotation: state.emptyStateRotation + 1,
    }));
  },

  renameConversation: async (id, title) => {
    const trimmed = title.trim();
    if (!trimmed) return false;
    set({ chatError: null });
    try {
      const updated = await backendCall("assistant_rename_conversation", {
        id,
        title: trimmed,
      });
      set((state) => ({
        conversations: state.conversations.map((c) => (c.id === id ? updated : c)),
      }));
      return true;
    } catch (err: unknown) {
      set({ chatError: toStoreDisplayError(err, "assistant_rename_conversation") });
      return false;
    }
  },

  deleteConversation: async (id) => {
    set({ chatError: null });
    try {
      await backendCall("assistant_delete_conversation", { id });
      set((state) => {
        const nextConversations = state.conversations.filter((c) => c.id !== id);
        const nextMessages = { ...state.messagesByConversation };
        const nextActions = { ...state.actionsByConversation };
        delete nextMessages[id];
        delete nextActions[id];
        return {
          conversations: nextConversations,
          activeConversationId:
            state.activeConversationId === id ? null : state.activeConversationId,
          messagesByConversation: nextMessages,
          actionsByConversation: nextActions,
        };
      });
      return true;
    } catch (err: unknown) {
      set({ chatError: toStoreDisplayError(err, "assistant_delete_conversation") });
      return false;
    }
  },

  sendMessage: async (rawContent) => {
    const content = rawContent.trim();
    if (!content) return false;

    const state = get();
    const targetConversationId = state.activeConversationId;
    if (
      (targetConversationId && state.sendingByConversation[targetConversationId]) ||
      (!targetConversationId && state.pendingNewConversation !== null)
    ) {
      return false;
    }

    // MUST subscribe to cobalt://assistant-delta BEFORE invoking assistant_send
    try {
      await ensureEventSubscriptions();
    } catch (err: unknown) {
      set({ chatError: toStoreDisplayError(err, "assistant_send") });
      return false;
    }

    optimisticCounter += 1;
    const optimisticId = `__optimistic__:${optimisticCounter}`;
    const nowIso = new Date().toISOString();
    const projectId = targetConversationId === null ? state.draftProjectId : undefined;

    if (targetConversationId) {
      const optimisticUserMessage: AssistantMessage = {
        id: optimisticId,
        conversation_id: targetConversationId,
        provider_id: null,
        role: "user",
        content,
        status: "done",
        citations: [],
        sent_memory_ids: [],
        sent_board_items: 0,
        error: null,
        created_at: nowIso,
      };
      set((s) => ({
        chatError: null,
        draftPrompt: "",
        messagesByConversation: {
          ...s.messagesByConversation,
          [targetConversationId]: [
            ...(s.messagesByConversation[targetConversationId] ?? []),
            optimisticUserMessage,
          ],
        },
        sendingByConversation: {
          ...s.sendingByConversation,
          [targetConversationId]: true,
        },
      }));
    } else {
      set({
        chatError: null,
        draftPrompt: "",
        pendingNewConversation: {
          optimisticId,
          content,
          projectId: projectId ?? null,
          createdAt: nowIso,
        },
      });
    }

    try {
      const turn = await backendCall("assistant_send", {
        conversation_id: targetConversationId,
        project_id: targetConversationId === null ? (projectId ?? null) : null,
        content,
      });

      const key = streamKey(turn.conversation_id, turn.message_id);
      const alreadyTerminated = terminatedMessageIds.has(key);

      set((s) => {
        const nextMessages = { ...s.messagesByConversation };
        let pendingNewConversation = s.pendingNewConversation;
        let activeConversationId = s.activeConversationId;

        if (pendingNewConversation !== null) {
          const existing = nextMessages[turn.conversation_id] ?? [];
          if (!existing.some((m) => m.id === pendingNewConversation!.optimisticId)) {
            nextMessages[turn.conversation_id] = [
              {
                id: pendingNewConversation.optimisticId,
                conversation_id: turn.conversation_id,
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
              ...existing,
            ];
          }
          if (activeConversationId === null) {
            activeConversationId = turn.conversation_id;
          }
          pendingNewConversation = null;
        }

        const nextStreaming = { ...s.streamingByKey };
        const nextActiveStream = { ...s.activeStreamMessageByConversation };
        const nextSending = { ...s.sendingByConversation };

        if (!alreadyTerminated) {
          if (!nextStreaming[key]) {
            nextStreaming[key] = {
              conversationId: turn.conversation_id,
              messageId: turn.message_id,
              text: "",
              toolCalls: [],
              citations: [],
              actions: [],
              retryingAttempt: null,
              startedAt: nowIso,
            };
          }
          nextActiveStream[turn.conversation_id] = turn.message_id;
          nextSending[turn.conversation_id] = true;
        } else {
          delete nextSending[turn.conversation_id];
        }

        return {
          activeConversationId,
          pendingNewConversation,
          messagesByConversation: nextMessages,
          streamingByKey: nextStreaming,
          activeStreamMessageByConversation: nextActiveStream,
          sendingByConversation: nextSending,
        };
      });

      void get().loadConversations();
      return true;
    } catch (err: unknown) {
      const activeModel =
        get().providers.find((p) => p.id === get().activeProviderId)?.model ?? null;
      set((s) => {
        const nextMessages = { ...s.messagesByConversation };
        const nextSending = { ...s.sendingByConversation };
        if (targetConversationId) {
          nextMessages[targetConversationId] = (
            nextMessages[targetConversationId] ?? []
          ).filter((m) => m.id !== optimisticId);
          delete nextSending[targetConversationId];
        }
        return {
          pendingNewConversation:
            s.pendingNewConversation?.optimisticId === optimisticId
              ? null
              : s.pendingNewConversation,
          messagesByConversation: nextMessages,
          sendingByConversation: nextSending,
          draftPrompt: s.draftPrompt || content,
          chatError: toStoreDisplayError(err, {
            command: "assistant_send",
            model: activeModel,
          }),
        };
      });
      return false;
    }
  },

  cancelTurn: async (conversationId) => {
    set((s) => ({
      cancellingByConversation: { ...s.cancellingByConversation, [conversationId]: true },
    }));
    try {
      await backendCall("assistant_cancel", { id: conversationId });
    } catch (err: unknown) {
      set((s) => {
        const nextCancelling = { ...s.cancellingByConversation };
        delete nextCancelling[conversationId];
        return {
          cancellingByConversation: nextCancelling,
          chatError: toStoreDisplayError(err, "assistant_cancel"),
        };
      });
    }
  },

  confirmAction: async (conversationId, actionId) => {
    set((s) => {
      const nextErr = { ...s.actionErrorById };
      delete nextErr[actionId];
      return {
        actionBusyById: { ...s.actionBusyById, [actionId]: "confirm" },
        actionErrorById: nextErr,
      };
    });
    try {
      const updated = await backendCall("assistant_confirm_action", { id: actionId });
      set((s) => {
        const nextBusy = { ...s.actionBusyById };
        delete nextBusy[actionId];
        return {
          actionBusyById: nextBusy,
          actionsByConversation: {
            ...s.actionsByConversation,
            [conversationId]: upsertAction(
              s.actionsByConversation[conversationId] ?? [],
              updated,
            ),
          },
        };
      });
      if (updated.mutation.kind === "create_group") {
        void get().loadGroups();
      }
      return updated;
    } catch (err: unknown) {
      set((s) => {
        const nextBusy = { ...s.actionBusyById };
        delete nextBusy[actionId];
        return {
          actionBusyById: nextBusy,
          actionErrorById: {
            ...s.actionErrorById,
            [actionId]: toStoreDisplayError(err, "assistant_confirm_action"),
          },
        };
      });
      return null;
    }
  },

  rejectAction: async (conversationId, actionId) => {
    set((s) => {
      const nextErr = { ...s.actionErrorById };
      delete nextErr[actionId];
      return {
        actionBusyById: { ...s.actionBusyById, [actionId]: "reject" },
        actionErrorById: nextErr,
      };
    });
    try {
      const updated = await backendCall("assistant_reject_action", { id: actionId });
      set((s) => {
        const nextBusy = { ...s.actionBusyById };
        delete nextBusy[actionId];
        return {
          actionBusyById: nextBusy,
          actionsByConversation: {
            ...s.actionsByConversation,
            [conversationId]: upsertAction(
              s.actionsByConversation[conversationId] ?? [],
              updated,
            ),
          },
        };
      });
      return updated;
    } catch (err: unknown) {
      set((s) => {
        const nextBusy = { ...s.actionBusyById };
        delete nextBusy[actionId];
        return {
          actionBusyById: nextBusy,
          actionErrorById: {
            ...s.actionErrorById,
            [actionId]: toStoreDisplayError(err, "assistant_reject_action"),
          },
        };
      });
      return null;
    }
  },

  undoAction: async (conversationId, actionId) => {
    set((s) => {
      const nextErr = { ...s.actionErrorById };
      delete nextErr[actionId];
      return {
        actionBusyById: { ...s.actionBusyById, [actionId]: "undo" },
        actionErrorById: nextErr,
      };
    });
    try {
      const updated = await backendCall("assistant_undo_action", { id: actionId });
      set((s) => {
        const nextBusy = { ...s.actionBusyById };
        delete nextBusy[actionId];
        return {
          actionBusyById: nextBusy,
          actionsByConversation: {
            ...s.actionsByConversation,
            [conversationId]: upsertAction(
              s.actionsByConversation[conversationId] ?? [],
              updated,
            ),
          },
        };
      });
      if (updated.mutation.kind === "create_group") {
        void get().loadGroups();
      }
      return updated;
    } catch (err: unknown) {
      set((s) => {
        const nextBusy = { ...s.actionBusyById };
        delete nextBusy[actionId];
        return {
          actionBusyById: nextBusy,
          actionErrorById: {
            ...s.actionErrorById,
            [actionId]: toStoreDisplayError(err, "assistant_undo_action"),
          },
        };
      });
      return null;
    }
  },

  clearActionError: (actionId) =>
    set((s) => {
      if (!(actionId in s.actionErrorById)) return s;
      const next = { ...s.actionErrorById };
      delete next[actionId];
      return { actionErrorById: next };
    }),

  loadGroups: async () => {
    set({ groupsLoading: true, groupsError: null });
    try {
      const groups = await backendCall("assistant_list_groups");
      set({ groups, groupsLoading: false });
      return groups;
    } catch (err: unknown) {
      set({
        groupsLoading: false,
        groupsError: toStoreDisplayError(err, "assistant_list_groups"),
      });
      return [];
    }
  },

  openGroupIn3D: async (group) => {
    set({ openingGroupId: group.id, groupsError: null });
    try {
      const ids = await resolveGroupMemoryIds(group);
      if (get().fullScreen) {
        set({ fullScreen: false });
      }
      if (ids.length === 0) {
        useThemeStore.getState().pushThemeToast({
          kind: "warning",
          message: i18n.t("assistant.groups.emptyResultToast", { name: group.name }),
        });
        return;
      }
      focusNodes(ids, {
        mode: "filter",
        navigate: true,
        title: group.name,
      });
    } catch (err: unknown) {
      set({ groupsError: toStoreDisplayError(err, "search_memories") });
    } finally {
      set({ openingGroupId: null });
    }
  },

  subscribeEvents: async () => {
    subscriberRefCount += 1;
    await ensureEventSubscriptions();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      subscriberRefCount = Math.max(0, subscriberRefCount - 1);
      if (subscriberRefCount === 0) {
        if (textDeltaRafId !== 0) {
          window.cancelAnimationFrame(textDeltaRafId);
          textDeltaRafId = 0;
        }
        pendingTextDeltas.clear();
        unlistenDelta?.();
        unlistenGraphAction?.();
        unlistenDelta = null;
        unlistenGraphAction = null;
        eventSubscriptionPromise = null;
      }
    };
  },
}));
