import { memo, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import {
  Atom,
  Box,
  Brain,
  ChartScatter,
  ChevronLeft,
  ChevronRight,
  Compass,
  FileUp,
  Layers,
  LayoutGrid,
  Orbit,
  Pencil,
  Plus,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { backendCall } from "@/lib/backend";
import { pickSinglePath } from "@/lib/dialogs";
import { formatAiClientName } from "@/lib/format";
import { toDisplayError } from "@/lib/friendlyError";
import { useCustomGraphStore, useGraphEditorStore, useUiStore } from "@/stores";
import type { ClusterSizeMetric, LayoutType } from "@/types/contracts";
import { GraphEditor } from "./custom/GraphEditor";
import { defaultSpec } from "./custom/specEdit";
import { BUILTIN_LAYOUT_TYPES } from "./layouts";

interface LayoutsPanelProps {
  activeLayout: LayoutType;
  clusterSizeMetric: ClusterSizeMetric;
  hasCustomMesh?: boolean;
  onSelectLayout: (layout: LayoutType) => void;
  onSelectSizeMetric: (metric: ClusterSizeMetric) => void;
}

const LAYOUT_ICONS: Record<LayoutType, LucideIcon> = {
  galaxy: Atom,
  brain: Brain,
  neural_net: Layers,
  project_islands: LayoutGrid,
  custom_mesh: Box,
  vector_space: Orbit,
  // Retired (v1.32.0): never listed.
  // Retired views are drawn as the galaxy (see RETIRED_LAYOUT_TYPES).
  knowledge_tree: Atom,
  project_clusters: Atom,
};

export const LayoutsPanel = memo(function LayoutsPanel({
  activeLayout,
  clusterSizeMetric,
  hasCustomMesh = false,
  onSelectLayout,
  onSelectSizeMetric,
}: LayoutsPanelProps) {
  const { t } = useTranslation();
  const { collapsed, toggleLayoutsPanel } = useUiStore(
    useShallow((s) => ({
      collapsed: s.layoutsPanelCollapsed,
      toggleLayoutsPanel: s.toggleLayoutsPanel,
    })),
  );

  const { saved, savedLoaded, active, show, close, loadSaved, deleteSaved } = useCustomGraphStore(
    useShallow((s) => ({
      saved: s.saved,
      savedLoaded: s.savedLoaded,
      active: s.active,
      show: s.show,
      close: s.close,
      loadSaved: s.loadSaved,
      deleteSaved: s.deleteSaved,
    })),
  );
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const editorOpen = useGraphEditorStore((s) => s.draft !== null);
  const startEditor = useGraphEditorStore((s) => s.start);
  const closeEditor = useGraphEditorStore((s) => s.close);

  const handleImport = async () => {
    setImportError(null);
    const path = await pickSinglePath({
      filters: [{ name: "Cobalt graph", extensions: ["cobalt-graph"] }],
    });
    if (!path) return;
    try {
      const graph = await backendCall("import_saved_graph", { path });
      await loadSaved();
      void show(graph.spec, false, graph.created_by);
    } catch (err) {
      setImportError(toDisplayError(err, t, "import_saved_graph").message);
    }
  };

  useEffect(() => {
    if (!savedLoaded) void loadSaved();
  }, [loadSaved, savedLoaded]);

  const visibleLayouts: readonly LayoutType[] =
    hasCustomMesh || activeLayout === "custom_mesh"
      ? [...BUILTIN_LAYOUT_TYPES, "custom_mesh"]
      : BUILTIN_LAYOUT_TYPES;

  const activeGraph = active;

  const toggleLabel = collapsed
    ? t("brain.layouts.expandPanel")
    : t("brain.layouts.collapsePanel");

  const handleCycleClusterMetric = () => {
    onSelectSizeMetric(clusterSizeMetric === "vectors" ? "tokens" : "vectors");
  };

  return (
    <aside
      aria-label={t("brain.layouts.label")}
      className={`flex shrink-0 flex-col overflow-hidden border-l border-rule bg-surface transition-[width] duration-200 ease-out motion-reduce:transition-none ${
        collapsed ? "w-12" : "w-64"
      }`}
    >
      {/* Header (mirrors left Sidebar masthead) */}
      {collapsed ? (
        <div className="flex flex-col items-center gap-2 border-b border-rule px-1.5 py-3">
          <button
            type="button"
            onClick={toggleLayoutsPanel}
            aria-label={toggleLabel}
            aria-expanded={false}
            title={toggleLabel}
            className="inline-flex h-7 w-full items-center justify-center rounded-[2px] border border-transparent text-bone-muted transition-colors hover:border-rule hover:bg-surface-2 hover:text-bone focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
          >
            <ChevronLeft size={14} aria-hidden />
          </button>
        </div>
      ) : (
        <div className="border-b border-rule px-4 py-3.5">
          <div className="flex w-56 items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2 whitespace-nowrap">
              <Compass size={15} className="shrink-0 text-cobalt-ink" aria-hidden />
              <span className="truncate font-display text-sm font-semibold tracking-tight text-bone">
                {t("brain.layouts.label")}
              </span>
            </div>
            <button
              type="button"
              onClick={toggleLayoutsPanel}
              aria-label={toggleLabel}
              aria-expanded={true}
              title={toggleLabel}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border border-transparent text-bone-subtle transition-colors hover:border-rule hover:bg-surface-2 hover:text-bone focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
            >
              <ChevronRight size={14} aria-hidden />
            </button>
          </div>
          <p className="mt-1.5 w-56 text-[11px] leading-relaxed text-bone-muted">
            {t("brain.layouts.panelSubtitle")}
          </p>
        </div>
      )}

      {/* Vertical layout list */}
      <div
        role="group"
        aria-label={t("brain.layouts.label")}
        className={`flex flex-1 flex-col gap-1 overflow-y-auto ${
          collapsed ? "px-1.5 py-2.5" : "p-2.5"
        }`}
      >
        {visibleLayouts.map((layout) => {
          const Icon = LAYOUT_ICONS[layout];
          const active = activeLayout === layout && !activeGraph;
          const name = t(`brain.layouts.${layout}`);
          const description = t(`brain.layouts.descriptions.${layout}`);

          return (
            <button
              key={layout}
              type="button"
              onClick={() => {
                // Picking a built-in layout leaves any custom graph (nodes travel back).
                if (activeGraph) close();
                closeEditor();
                onSelectLayout(layout);
              }}
              aria-pressed={active}
              aria-label={collapsed ? name : undefined}
              title={collapsed ? `${name} — ${description}` : description}
              className={`group flex w-full rounded-[2px] border transition-colors focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none ${
                collapsed
                  ? "h-9 items-center justify-center px-0"
                  : "items-start gap-2.5 px-2.5 py-2 text-left"
              } ${
                active
                  ? "border-cobalt-rule/70 border-l-2 border-l-cobalt bg-cobalt-wash text-bone"
                  : "border-transparent bg-surface text-bone-muted hover:border-rule hover:bg-surface-2 hover:text-bone"
              }`}
            >
              {collapsed ? (
                <Icon
                  size={15}
                  className={
                    active
                      ? "shrink-0 text-cobalt-ink"
                      : "shrink-0 text-bone-subtle group-hover:text-bone-muted"
                  }
                  aria-hidden
                />
              ) : (
                <>
                  <Icon
                    size={15}
                    className={`mt-0.5 shrink-0 ${
                      active
                        ? "text-cobalt-ink"
                        : "text-bone-subtle group-hover:text-bone-muted"
                    }`}
                    aria-hidden
                  />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex items-center justify-between gap-1.5">
                      <span className="truncate text-[13px] font-medium leading-tight">
                        {name}
                      </span>
                      {active && (
                        <span
                          className="h-1.5 w-1.5 shrink-0 rounded-full bg-cobalt-ink"
                          aria-hidden
                        />
                      )}
                    </span>
                    <span
                      className={`mt-0.5 truncate text-[11px] leading-snug ${
                        active ? "text-bone-muted" : "text-bone-subtle"
                      }`}
                    >
                      {description}
                    </span>
                  </span>
                </>
              )}
            </button>
          );
        })}

        {/* Graph editor (graph spec v2 phase 3): create or edit a graph without the chat */}
        {!collapsed &&
          (editorOpen ? (
            <GraphEditor />
          ) : (
            <div className="mt-3 border-t border-rule pt-3">
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => startEditor(defaultSpec(t("customGraph.editor.newTitle")), null)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt-wash px-2 py-1.5 font-mono text-[11px] whitespace-nowrap text-cobalt-ink transition-colors hover:bg-surface-2 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
                >
                  <Plus size={12} className="shrink-0" aria-hidden />
                  {t("customGraph.editor.create")}
                </button>
                <button
                  type="button"
                  onClick={() => void handleImport()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-[2px] border border-rule px-2 py-1.5 font-mono text-[11px] whitespace-nowrap text-bone-muted transition-colors hover:border-rule-strong hover:text-bone focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
                >
                  <FileUp size={12} className="shrink-0" aria-hidden />
                  {t("customGraph.editor.import")}
                </button>
              </div>
              {importError && (
                <p role="alert" className="mt-1.5 text-[11px] leading-relaxed text-cinnabar">
                  {importError}
                </p>
              )}
            </div>
          ))}

        {/* "Mis gráficos": graphs the user asked an AI to create (v1.25.0) */}
        {saved.length > 0 && (
          <div className={collapsed ? "mt-2 border-t border-rule pt-2" : "mt-3 border-t border-rule pt-3"}>
            {!collapsed && (
              <div className="px-1 pb-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-bone-subtle">
                {t("customGraph.myGraphs")}
              </div>
            )}
            <div className="flex flex-col gap-1">
              {saved.map((g) => {
                const isActive = !!activeGraph && !activeGraph.temporary && activeGraph.spec.id === g.spec.id;
                const askingDelete = confirmDelete === g.spec.id;
                return (
                  <div key={g.spec.id} className="group/graph relative">
                    <button
                      type="button"
                      onClick={() => void show(g.spec, false, g.created_by)}
                      aria-pressed={isActive}
                      aria-label={collapsed ? g.spec.title : undefined}
                      title={g.spec.description ?? g.spec.title}
                      className={`flex w-full rounded-[2px] border transition-colors focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none ${
                        collapsed ? "h-9 items-center justify-center" : "items-start gap-2.5 px-2.5 py-2 pr-14 text-left"
                      } ${
                        isActive
                          ? "border-cobalt-rule/70 border-l-2 border-l-cobalt bg-cobalt-wash text-bone"
                          : "border-transparent bg-surface text-bone-muted hover:border-rule hover:bg-surface-2 hover:text-bone"
                      }`}
                    >
                      <ChartScatter
                        size={15}
                        className={`${collapsed ? "" : "mt-0.5"} shrink-0 ${isActive ? "text-cobalt-ink" : "text-bone-subtle"}`}
                        aria-hidden
                      />
                      {!collapsed && (
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="line-clamp-2 text-[13px] font-medium leading-tight">{g.spec.title}</span>
                          <span className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-bone-subtle">
                            {g.spec.description ??
                              t("customGraph.createdBy", {
                                client: formatAiClientName(g.created_by),
                              })}
                          </span>
                        </span>
                      )}
                    </button>
                    {!collapsed && !askingDelete && (
                      <button
                        type="button"
                        onClick={() => startEditor(g.spec, g.spec.id)}
                        aria-label={t("customGraph.editor.edit")}
                        title={t("customGraph.editor.edit")}
                        className="absolute right-8 top-2 inline-flex h-6 items-center justify-center rounded-[2px] px-1 text-bone-subtle opacity-0 transition-opacity hover:text-cobalt-ink focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none group-hover/graph:opacity-100"
                      >
                        <Pencil size={12} aria-hidden />
                      </button>
                    )}
                    {!collapsed && (
                      <button
                        type="button"
                        onClick={() => {
                          if (askingDelete) {
                            setConfirmDelete(null);
                            void deleteSaved(g.spec.id);
                          } else {
                            setConfirmDelete(g.spec.id);
                          }
                        }}
                        onBlur={() => setConfirmDelete(null)}
                        aria-label={askingDelete ? t("customGraph.confirmDelete") : t("customGraph.delete")}
                        title={askingDelete ? t("customGraph.confirmDelete") : t("customGraph.delete")}
                        className={`absolute right-1.5 top-2 inline-flex h-6 items-center justify-center rounded-[2px] px-1 text-[10px] transition-opacity focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none ${
                          askingDelete
                            ? "border border-cinnabar-rule bg-cinnabar-wash font-mono text-cinnabar opacity-100"
                            : "text-bone-subtle opacity-0 hover:text-cinnabar group-hover/graph:opacity-100"
                        }`}
                      >
                        {askingDelete ? t("customGraph.confirmDeleteShort") : <Trash2 size={12} aria-hidden />}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Contextual cluster size metric footer when project_islands is active */}
      {activeLayout === "project_islands" &&
        (collapsed ? (
          <div className="flex flex-col items-center border-t border-rule bg-surface px-1.5 py-2.5">
            <button
              type="button"
              onClick={handleCycleClusterMetric}
              title={`${t("brain.clusterMetric.label")}: ${t(
                `brain.clusterMetric.${clusterSizeMetric}`,
              )}`}
              aria-label={`${t("brain.clusterMetric.label")}: ${t(
                `brain.clusterMetric.${clusterSizeMetric}`,
              )}`}
              className="inline-flex h-7 w-full items-center justify-center rounded-[2px] border border-cobalt-rule bg-cobalt-wash font-mono text-[10px] font-medium uppercase tracking-wider text-cobalt-ink transition-colors hover:bg-surface-2 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
            >
              {clusterSizeMetric === "vectors" ? "V" : "T"}
            </button>
          </div>
        ) : (
          <div className="border-t border-rule bg-surface px-4 py-3 text-xs text-bone-muted">
            <div className="w-56 space-y-2">
              <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-bone-subtle">
                {t("brain.clusterMetric.label")}
              </div>
              <div
                role="group"
                aria-label={t("brain.clusterMetric.label")}
                className="grid grid-cols-2 gap-1 rounded-[2px] border border-rule-strong bg-void p-0.5 font-mono text-[10px]"
              >
                {(["vectors", "tokens"] as const).map((metric) => {
                  const active = clusterSizeMetric === metric;
                  return (
                    <button
                      key={metric}
                      type="button"
                      onClick={() => onSelectSizeMetric(metric)}
                      aria-pressed={active}
                      className={`rounded-[1px] px-2 py-1 uppercase tracking-[0.08em] transition-colors focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none ${
                        active
                          ? "bg-cobalt font-semibold text-bone"
                          : "text-bone-muted hover:bg-surface-2 hover:text-bone"
                      }`}
                    >
                      {t(`brain.clusterMetric.${metric}`)}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        ))}
    </aside>
  );
});
