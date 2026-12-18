import { lazy, Suspense, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { backendOn } from "@/lib/backend";
import { focusNodes } from "@/lib/focusNodes";
import { formatAiClientName } from "@/lib/format";
import { isTauri } from "@/lib/ipc";
import {
  QUICKNOTE_CONFLICTS_STORAGE_KEY,
  QUICKNOTE_INSPECT_STORAGE_KEY,
} from "@/lib/savings";
import { applyThemeToRoot } from "@/lib/themeEngine";
import { Skeleton } from "@/components/ui";
import {
  useAssistantStore,
  useBranchesStore,
  useCliActivityStore,
  useHardwareStore,
  useIngestStore,
  useMemoryStore,
  useProposalsStore,
  useSettingsStore,
  useSynapticStore,
  useTelemetryStore,
  useThemeStore,
  useUiStore,
  useCustomGraphStore,
} from "@/stores";
import { DropIngestHost } from "@/components/projects/DropIngestHost";
import { CliActivityShellBar } from "@/components/shell/CliActivityShellBar";
import { CobaltMark } from "@/components/shell/CobaltMark";
import { DesktopOnlyNotice } from "@/components/shell/DesktopOnlyNotice";
import { EasedRow } from "@/components/shell/EasedRow";
import { SectionTabs } from "@/components/shell/SectionTabs";
import { IngestShellIndicator } from "@/components/shell/IngestShellIndicator";
import { Sidebar } from "@/components/shell/Sidebar";
import { TopShellBar } from "@/components/shell/TopShellBar";
import { WelcomeGreeting } from "@/components/shell/WelcomeGreeting";
import { ModelUpgradeNotice } from "@/components/shell/ModelUpgradeNotice";
import { UpdateNotice } from "@/components/shell/UpdateNotice";
import { GettingStartedHost } from "@/components/shell/GettingStartedGuide";
import { WhatsNewHost } from "@/components/shell/WhatsNewDialog";
import { ThemeToastHost } from "@/components/store/ThemeToastHost";
import { BUILTIN_THEME_ID, type ConflictHint, type MemoryChanged, type Uuid } from "@/types/contracts";

// Route-level & side-panel code splitting to cut startup JS & RAM (recharts, react-markdown, three, etc.)
const BrainCanvas = lazy(() =>
  import("@/components/canvas3d/BrainCanvas").then((m) => ({ default: m.BrainCanvas })),
);
const LibraryView = lazy(() =>
  import("@/components/library/LibraryView").then((m) => ({ default: m.LibraryView })),
);
const TelemetryView = lazy(() =>
  import("@/components/telemetry/TelemetryView").then((m) => ({ default: m.TelemetryView })),
);
const AgentsView = lazy(() =>
  import("@/components/agents/AgentsView").then((m) => ({ default: m.AgentsView })),
);
const StatsView = lazy(() =>
  import("@/components/stats/StatsView").then((m) => ({ default: m.StatsView })),
);
const ConnectorsView = lazy(() =>
  import("@/components/connectors/ConnectorsView").then((m) => ({ default: m.ConnectorsView })),
);
const ToolsView = lazy(() =>
  import("@/components/tools/ToolsView").then((m) => ({ default: m.ToolsView })),
);
const ThemeStoreView = lazy(() =>
  import("@/components/store/ThemeStoreView").then((m) => ({ default: m.ThemeStoreView })),
);
const HelpView = lazy(() =>
  import("@/components/help/HelpView").then((m) => ({ default: m.HelpView })),
);
const SettingsView = lazy(() =>
  import("@/components/settings/SettingsView").then((m) => ({ default: m.SettingsView })),
);
const OnboardingScreen = lazy(() =>
  import("@/components/onboarding/OnboardingScreen").then((m) => ({ default: m.OnboardingScreen })),
);
const AssistantPanel = lazy(() =>
  import("@/components/assistant/AssistantPanel").then((m) => ({ default: m.AssistantPanel })),
);
const ProposalsPanel = lazy(() =>
  import("@/components/shell/ProposalsPanel").then((m) => ({ default: m.ProposalsPanel })),
);
const ThemeEditorPanel = lazy(() =>
  import("@/components/store/ThemeEditorPanel").then((m) => ({ default: m.ThemeEditorPanel })),
);

const GRAPH_REFRESH_DEBOUNCE_MS = 260;
const MAX_PENDING_CHANGE_IDS = 512;

function RouteLoadingFallback() {
  const { t } = useTranslation();
  return (
    <div
      className="cobalt-view-fade flex h-full w-full flex-col items-center justify-center gap-6 bg-void p-6"
      aria-busy="true"
      aria-label={t("shell.loading")}
    >
      <CobaltMark size={96} />
      <Skeleton className="h-1.5 w-36" />
    </div>
  );
}

export default function App() {
  if (!isTauri()) {
    return <DesktopOnlyNotice />;
  }
  return <DesktopApp />;
}

function DesktopApp() {
  const { t } = useTranslation();
  const tRef = useRef(t);
  tRef.current = t;

  const { activeNav, showOnboardingOverride, loadAppInfo } = useUiStore(
    useShallow((s) => ({
      activeNav: s.activeNav,
      showOnboardingOverride: s.showOnboardingOverride,
      loadAppInfo: s.loadAppInfo,
    })),
  );

  const {
    onboardingCompleted,
    settingsLoaded,
    loadSettings,
    syncReadOnly,
    loadDaemonStatus,
    setDaemonStatus,
    loadVaultStatus,
    setVaultStatus,
  } = useSettingsStore(
    useShallow((s) => ({
      onboardingCompleted: s.settings.onboarding_completed,
      settingsLoaded: s.loaded,
      loadSettings: s.loadSettings,
      syncReadOnly: s.syncReadOnly,
      loadDaemonStatus: s.loadDaemonStatus,
      setDaemonStatus: s.setDaemonStatus,
      loadVaultStatus: s.loadVaultStatus,
      setVaultStatus: s.setVaultStatus,
    })),
  );

  const { loadHardwareAll, subscribeDownloadProgress, subscribeEngineSwapProgress } =
    useHardwareStore(
      useShallow((s) => ({
        loadHardwareAll: s.loadAll,
        subscribeDownloadProgress: s.subscribeDownloadProgress,
        subscribeEngineSwapProgress: s.subscribeEngineSwapProgress,
      })),
    );
  const subscribeIngestProgress = useIngestStore((s) => s.subscribeIngestProgress);
  const statusDetailsOpen = useUiStore((s) => s.statusDetailsOpen);
  const hasForegroundIngest = useIngestStore((s) => s.jobs.some((j) => !j.background));

  const loadGraph = useMemoryStore((s) => s.loadGraph);
  const loadBranches = useBranchesStore((s) => s.loadBranches);
  const { activeManifest, themeEditorOpen, loadInstalledThemes, setActiveTheme } = useThemeStore(
    useShallow((s) => ({
      activeManifest: s.manifest,
      themeEditorOpen: s.themeEditorOpen,
      loadInstalledThemes: s.loadInstalledThemes,
      setActiveTheme: s.setActiveTheme,
    })),
  );

  useEffect(() => {
    applyThemeToRoot(activeManifest);
  }, [activeManifest]);

  const pushActivity = useTelemetryStore((s) => s.pushActivity);
  const { ingestActivity, pulseMemoryChange } = useSynapticStore(
    useShallow((s) => ({
      ingestActivity: s.ingestActivity,
      pulseMemoryChange: s.pulseMemoryChange,
    })),
  );
  const ingestCliActivity = useCliActivityStore((s) => s.ingestCliActivity);
  const { proposalsOpen, loadInitialPendingProposals, syncProposalsPendingFromEvent } =
    useProposalsStore(
      useShallow((s) => ({
        proposalsOpen: s.open,
        loadInitialPendingProposals: s.loadInitialPendingCount,
        syncProposalsPendingFromEvent: s.syncPendingCountFromEvent,
      })),
    );
  const { assistantOpen, loadAssistantProviders, subscribeAssistantEvents } = useAssistantStore(
    useShallow((s) => ({
      assistantOpen: s.panelOpen,
      loadAssistantProviders: s.loadProviders,
      subscribeAssistantEvents: s.subscribeEvents,
    })),
  );

  useEffect(() => {
    void loadAppInfo();
    void loadSettings().then((loaded) => {
      if (loaded.active_theme_id && loaded.active_theme_id !== BUILTIN_THEME_ID) {
        void setActiveTheme(loaded.active_theme_id);
      }
    });
    void loadHardwareAll();
    void loadBranches();
    void loadInstalledThemes();
    void loadDaemonStatus();
    void loadVaultStatus();
    void loadGraph(undefined, { forceFull: true });
    void loadInitialPendingProposals();
    void loadAssistantProviders();

    let active = true;
    let refreshTimer: number | null = null;
    let deferredRefreshWhileHidden = false;
    let deferredHiddenChange: MemoryChanged | null = null;
    let memoryChangeRafId = 0;
    const pendingMemoryChanges = new Map<
      string,
      { kind: MemoryChanged["kind"]; source_client: string | null; ids: Set<Uuid> }
    >();
    const unlisteners: Array<() => void> = [];

    const register = (promise: Promise<() => void>) => {
      void promise.then((fn) => {
        if (active) {
          unlisteners.push(fn);
        } else {
          fn();
        }
      });
    };

    const runGraphRefresh = () => {
      if (refreshTimer !== null) {
        window.clearTimeout(refreshTimer);
        refreshTimer = null;
      }
      if (!active) return;
      if (typeof document !== "undefined" && document.hidden) {
        deferredRefreshWhileHidden = true;
        return;
      }
      deferredRefreshWhileHidden = false;
      void useMemoryStore.getState().refreshGraphDelta();
    };

    const scheduleGraphRefresh = () => {
      if (typeof document !== "undefined" && document.hidden) {
        deferredRefreshWhileHidden = true;
        if (refreshTimer !== null) {
          window.clearTimeout(refreshTimer);
          refreshTimer = null;
        }
        return;
      }

      if (refreshTimer !== null) {
        window.clearTimeout(refreshTimer);
      }
      refreshTimer = window.setTimeout(runGraphRefresh, GRAPH_REFRESH_DEBOUNCE_MS);
    };

    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        if (deferredHiddenChange !== null) {
          const summary = deferredHiddenChange;
          deferredHiddenChange = null;
          useMemoryStore.getState().recordMemoryChange(summary);
        }
        if (deferredRefreshWhileHidden) {
          runGraphRefresh();
        }
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }

    const flushMemoryChanges = () => {
      memoryChangeRafId = 0;
      if (!active || pendingMemoryChanges.size === 0) return;

      const batches: MemoryChanged[] = [];
      for (const entry of pendingMemoryChanges.values()) {
        batches.push({
          kind: entry.kind,
          memory_ids: Array.from(entry.ids),
          source_client: entry.source_client,
        });
      }
      pendingMemoryChanges.clear();

      const memStore = useMemoryStore.getState();
      for (const batch of batches) {
        memStore.recordMemoryChange(batch);
        pulseMemoryChange(batch.kind, batch.memory_ids, batch.source_client);
        if (batch.kind === "deleted") {
          memStore.pruneSelectedNodes(batch.memory_ids);
        }
      }

      scheduleGraphRefresh();
    };

    register(subscribeDownloadProgress());
    register(subscribeEngineSwapProgress());
    register(subscribeIngestProgress());
    register(subscribeAssistantEvents());

    register(
      backendOn("cobalt://mcp-activity", (payload) => {
        pushActivity(payload);
        ingestActivity(payload);
      }),
    );

    register(
      backendOn("cobalt://memory-changed", (payload) => {
        // While hidden, WebKit pauses RAF — never accumulate unbounded ID arrays in memory.
        if (typeof document !== "undefined" && document.hidden) {
          deferredRefreshWhileHidden = true;
          deferredHiddenChange = {
            kind: payload.kind,
            memory_ids: [],
            source_client: payload.source_client,
          };
          if (pendingMemoryChanges.size > 0) {
            pendingMemoryChanges.clear();
          }
          if (memoryChangeRafId !== 0) {
            window.cancelAnimationFrame(memoryChangeRafId);
            memoryChangeRafId = 0;
          }
          return;
        }

        const key = `${payload.kind}:${payload.source_client ?? ""}`;
        let existing = pendingMemoryChanges.get(key);
        if (!existing) {
          existing = {
            kind: payload.kind,
            source_client: payload.source_client,
            ids: new Set<Uuid>(),
          };
          pendingMemoryChanges.set(key, existing);
        }
        for (let i = 0; i < payload.memory_ids.length; i += 1) {
          if (existing.ids.size >= MAX_PENDING_CHANGE_IDS) break;
          const id = payload.memory_ids[i];
          if (id) existing.ids.add(id);
        }
        if (memoryChangeRafId === 0) {
          memoryChangeRafId = window.requestAnimationFrame(flushMemoryChanges);
        }
      }),
    );

    register(
      backendOn("cobalt://read-only-changed", (payload) => {
        syncReadOnly(payload.read_only);
      }),
    );

    register(
      backendOn("cobalt://daemon-status", (payload) => {
        setDaemonStatus(payload);
      }),
    );

    register(
      backendOn("cobalt://vault-status", (payload) => {
        setVaultStatus(payload);
      }),
    );

    register(
      backendOn("cobalt://cli-activity", (payload) => {
        ingestCliActivity(payload);
      }),
    );

    register(
      backendOn("cobalt://graph-show", (payload) => {
        // A custom graph from an AI: bring the brain view forward, then morph into it.
        const ui = useUiStore.getState();
        if (ui.activeNav !== "brain") ui.setActiveNav("brain");
        if (useAssistantStore.getState().fullScreen) {
          useAssistantStore.setState({ fullScreen: false });
        }
        void useCustomGraphStore
          .getState()
          .show(payload.spec, payload.temporary, payload.source_client);
      }),
    );

    register(
      backendOn("cobalt://proposals-changed", (payload) => {
        syncProposalsPendingFromEvent(payload.pending);
      }),
    );

    register(
      backendOn("cobalt://themes-changed", (payload) => {
        const themeState = useThemeStore.getState();
        themeState.bumpThemesVersion();
        void themeState.loadInstalledThemes();

        if (payload.applied) {
          void themeState.setActiveTheme(payload.theme_id);
          void useSettingsStore.getState().loadSettings();
        }

        if (payload.source_client !== "cobalt-ui") {
          themeState.pushThemeToast({
            kind: "ai_created",
            message: tRef.current("store.aiThemeCreatedToast", {
              name: payload.name,
              client: formatAiClientName(payload.source_client),
            }),
            themeId: payload.theme_id,
            themeName: payload.name,
            applied: payload.applied,
          });
        }
      }),
    );

    const onStorage = (event: StorageEvent) => {
      if (!event.newValue) return;
      if (event.key === QUICKNOTE_CONFLICTS_STORAGE_KEY) {
        try {
          const parsed = JSON.parse(event.newValue) as { conflicts?: ConflictHint[] };
          if (Array.isArray(parsed.conflicts) && parsed.conflicts.length > 0) {
            useThemeStore.getState().pushThemeToast({
              kind: "warning",
              message: tRef.current("conflicts.possibleToast", {
                count: parsed.conflicts.length,
              }),
              conflicts: parsed.conflicts,
            });
          }
        } catch {
          // Ignore malformed payload.
        }
      } else if (event.key === QUICKNOTE_INSPECT_STORAGE_KEY) {
        try {
          const parsed = JSON.parse(event.newValue) as { memoryId?: string };
          if (typeof parsed.memoryId === "string" && parsed.memoryId.length > 0) {
            focusNodes([parsed.memoryId]);
          }
        } catch {
          // Ignore malformed payload.
        }
      }
    };
    window.addEventListener("storage", onStorage);

    return () => {
      active = false;
      window.removeEventListener("storage", onStorage);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      if (memoryChangeRafId !== 0) {
        window.cancelAnimationFrame(memoryChangeRafId);
        memoryChangeRafId = 0;
      }
      pendingMemoryChanges.clear();
      if (refreshTimer !== null) {
        window.clearTimeout(refreshTimer);
      }
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  }, [
    ingestActivity,
    ingestCliActivity,
    loadAppInfo,
    loadAssistantProviders,
    loadBranches,
    loadDaemonStatus,
    loadGraph,
    loadHardwareAll,
    loadInitialPendingProposals,
    loadInstalledThemes,
    loadSettings,
    loadVaultStatus,
    pulseMemoryChange,
    pushActivity,
    setActiveTheme,
    setDaemonStatus,
    setVaultStatus,
    subscribeAssistantEvents,
    subscribeDownloadProgress,
    subscribeEngineSwapProgress,
    subscribeIngestProgress,
    syncProposalsPendingFromEvent,
    syncReadOnly,
  ]);

  return (
    <>
      {!settingsLoaded ? (
        <div className="cobalt-view-fade flex h-full w-full flex-col items-center justify-center gap-6 bg-void text-xs text-bone-muted">
          <CobaltMark size={96} />
          <div className="w-44 space-y-2 text-center">
            <Skeleton className="h-1.5 w-full" />
            <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-bone-muted">
              {t("shell.loading")}
            </div>
          </div>
        </div>
      ) : !onboardingCompleted || showOnboardingOverride ? (
        <div className="cobalt-view-enter h-full w-full">
          <Suspense fallback={<RouteLoadingFallback />}>
            <OnboardingScreen />
          </Suspense>
        </div>
      ) : (
        <div className="flex h-full w-full overflow-hidden bg-void text-bone">
          <Sidebar />
          <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-void">
            <TopShellBar />
            {/* Folded behind the header status pill; an import the user started stays visible. */}
            <EasedRow layer="z-30">
              {(statusDetailsOpen || hasForegroundIngest) && <IngestShellIndicator />}
            </EasedRow>
            <EasedRow layer="z-25">{statusDetailsOpen && <CliActivityShellBar />}</EasedRow>
            <SectionTabs />
            <div className="flex min-h-0 flex-1 overflow-hidden">
              <main className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-void">
                <div
                  key={activeNav}
                  className={`h-full w-full ${activeNav === "brain" ? "cobalt-view-fade" : "cobalt-view-enter"}`}
                >
                  <Suspense fallback={<RouteLoadingFallback />}>
                    {activeNav === "brain" && <BrainCanvas />}
                    {activeNav === "library" && <LibraryView />}
                    {activeNav === "telemetry" && <TelemetryView />}
                    {activeNav === "agents" && <AgentsView />}
                    {activeNav === "stats" && <StatsView />}
                    {activeNav === "connectors" && <ConnectorsView />}
                    {activeNav === "tools" && <ToolsView />}
                    {activeNav === "store" && <ThemeStoreView />}
                    {activeNav === "settings" && <SettingsView />}
                    {activeNav === "help" && <HelpView />}
                  </Suspense>
                </div>
                <WelcomeGreeting />
                {/* Bottom-right notices stack instead of covering each other. */}
                <div className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-[min(368px,calc(100vw-2rem))] flex-col gap-3 [&>*]:pointer-events-auto">
                  <ModelUpgradeNotice />
                  <UpdateNotice />
                </div>
              </main>
              {assistantOpen && (
                <Suspense fallback={null}>
                  <AssistantPanel />
                </Suspense>
              )}
              {proposalsOpen && (
                <Suspense fallback={null}>
                  <ProposalsPanel />
                </Suspense>
              )}
              {themeEditorOpen && (
                <Suspense fallback={null}>
                  <ThemeEditorPanel />
                </Suspense>
              )}
            </div>
            <ThemeToastHost />
            <DropIngestHost />
            <GettingStartedHost />
          </div>
        </div>
      )}
      <WhatsNewHost />
    </>
  );
}
