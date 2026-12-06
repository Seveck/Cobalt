/**
 * Bar shown above the filter dock while a custom graph is on screen (v1.25.0): what the graph is,
 * how many memories it covers, plain notes (e.g. grouped bubbles) and a way back to the normal
 * view. Saved graphs can also be exported.
 */
import { useTranslation } from "react-i18next";
import { ChartScatter, Download, Loader2, Pencil, X } from "lucide-react";
import { ErrorAlert } from "@/components/ui";
import { toDisplayError } from "@/lib/friendlyError";
import { backendCall } from "@/lib/backend";
import { pickSavePath } from "@/lib/dialogs";
import { formatCount } from "@/lib/format";
import { useGraphEditorStore, useUiStore, type ActiveCustomGraph } from "@/stores";

export interface CustomGraphBarProps {
  graph: ActiveCustomGraph | null;
  loading: boolean;
  error: unknown;
  onClose: () => void;
  onDismissError: () => void;
  reducedMotion: boolean;
}

export function CustomGraphBar({
  graph,
  loading,
  error,
  onClose,
  onDismissError,
  reducedMotion,
}: CustomGraphBarProps) {
  const { t, i18n } = useTranslation();
  const lang = i18n.resolvedLanguage ?? i18n.language;
  const editing = useGraphEditorStore((s) => s.draft !== null);
  const startEditor = useGraphEditorStore((s) => s.start);

  const handleEdit = () => {
    if (!graph) return;
    // The editor lives in the layouts panel: open the panel if it is collapsed.
    const ui = useUiStore.getState();
    if (ui.layoutsPanelCollapsed) ui.toggleLayoutsPanel();
    startEditor(graph.spec, graph.temporary ? null : graph.spec.id);
  };

  const handleExport = async () => {
    if (!graph || graph.temporary) return;
    const path = await pickSavePath({
      defaultPath: `${graph.spec.id}.cobalt-graph`,
      filters: [{ name: "Cobalt graph", extensions: ["cobalt-graph"] }],
    });
    if (!path) return;
    await backendCall("export_saved_graph", { id: graph.spec.id, path });
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className={`${
        reducedMotion ? "" : "cobalt-panel-enter-up"
      } pointer-events-auto flex flex-col gap-2 rounded-[2px] border border-cobalt-rule bg-surface/95 px-3 py-2 shadow-[0_10px_28px_rgba(0,0,0,0.68)]`}
    >
      {error !== null && error !== undefined && (
        <ErrorAlert
          error={toDisplayError(error, t, "resolve_graph")}
          compact
          onDismiss={onDismissError}
        />
      )}
      {(graph || loading) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2 text-[12px] text-bone">
            <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-[2px] border border-cobalt-rule bg-cobalt-wash px-1.5 font-mono text-[11px] font-semibold text-cobalt-ink">
              {loading ? (
                <Loader2 size={11} className={reducedMotion ? "" : "animate-spin"} aria-hidden />
              ) : (
                <ChartScatter size={11} aria-hidden />
              )}
              <span>
                {graph?.temporary === false
                  ? t("customGraph.savedBadge")
                  : t("customGraph.temporaryBadge")}
              </span>
            </span>
            {graph ? (
              <span className="min-w-0 truncate">
                <span className="font-semibold">{graph.spec.title}</span>
                <span className="text-bone-subtle">
                  {" · "}
                  {t("customGraph.memoriesCount", {
                    count: graph.resolved.total_nodes,
                    formattedCount: formatCount(graph.resolved.total_nodes, lang),
                  })}
                </span>
              </span>
            ) : (
              <span className="text-bone-subtle">{t("customGraph.loading")}</span>
            )}
          </div>
          {graph && (
            <div className="flex shrink-0 items-center gap-1.5">
              {!editing && (
                <button
                  type="button"
                  onClick={handleEdit}
                  className="inline-flex items-center gap-1.5 rounded-[2px] border border-rule px-2.5 py-1 font-mono text-[11px] text-bone-muted transition-colors hover:border-rule-strong hover:text-bone focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
                >
                  <Pencil size={12} aria-hidden />
                  <span>{t("customGraph.editor.edit")}</span>
                </button>
              )}
              {!graph.temporary && (
                <button
                  type="button"
                  onClick={() => void handleExport()}
                  className="inline-flex items-center gap-1.5 rounded-[2px] border border-rule px-2.5 py-1 font-mono text-[11px] text-bone-muted transition-colors hover:border-rule-strong hover:text-bone focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
                >
                  <Download size={12} aria-hidden />
                  <span>{t("customGraph.export")}</span>
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="inline-flex items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt-wash px-2.5 py-1 font-mono text-[11px] font-semibold text-cobalt-ink transition-colors hover:bg-cobalt hover:text-on-accent focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
              >
                <X size={12} aria-hidden />
                <span>{t("customGraph.close")}</span>
              </button>
            </div>
          )}
        </div>
      )}
      {graph && (graph.spec.description || graph.resolved.notes.length > 0) && (
        <p className="text-[11px] leading-snug text-bone-subtle">
          {[graph.spec.description, ...graph.resolved.notes].filter(Boolean).join(" ")}
        </p>
      )}
    </div>
  );
}
