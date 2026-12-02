import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import {
  AlertTriangle,
  Check,
  CheckSquare,
  Code2,
  Compass,
  Copy,
  FileCheck2,
  FilePlus2,
  Folder,
  FolderCode,
  FolderInput,
  FolderPlus,
  FolderSync,
  Globe,
  Inbox,
  Loader2,
  RefreshCw,
  Repeat,
  RotateCcw,
  ScanText,
  Search,
  ShieldAlert,
  Square,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { backendCall } from "@/lib/backend";
import { copyToClipboard, pickSinglePath, useFileDrop } from "@/lib/dialogs";
import { focusNodes } from "@/lib/focusNodes";
import { formatSourceLocation } from "@/lib/format";
import { toDisplayError, type DisplayError } from "@/lib/friendlyError";
import { extractFileName, isOcrNotInstalledMessage } from "@/lib/ingest";
import { staggerStyle } from "@/lib/motion";
import {
  buildMoveSelectionSummary,
  countDocumentFragments,
  formatMoveReportToast,
  GLOBAL_PROJECT_SENTINEL,
  isCodeProject,
  isUnsortedProjectName,
  resolveProjectColorByName,
  splitProjects,
  UNSORTED_PROJECT_COLOR,
  UNSORTED_PROJECT_NAME,
} from "@/lib/projects";
import { useVirtualList } from "@/lib/useVirtualList";
import {
  useLibraryStore,
  useMemoryStore,
  useSettingsStore,
  useThemeStore,
  useUiStore,
} from "@/stores";
import { CreateFolderDialog } from "@/components/projects/CreateFolderDialog";
import { FolderPickerDialog } from "@/components/projects/FolderPickerDialog";
import { UnsortedMemoriesPanel } from "@/components/projects/UnsortedMemoriesPanel";
import { ErrorAlert, OutdatedHitBanner, Select, Skeleton, type SelectOption } from "@/components/ui";
import {
  SOURCE_TYPES,
  type FileAvailability,
  type MemoryCategory,
  type Project,
  type ProjectScope,
  type ProjectStats,
  type ReusableAsset,
  type SourceType,
  type Uuid,
} from "@/types/contracts";

const AVAILABILITY_OPTIONS: readonly FileAvailability[] = [
  "available",
  "modified",
  "snippet_only",
  "missing",
];

const IPC_BATCH_CONCURRENCY = 6;

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
  isCancelled: () => boolean,
): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += limit) {
    if (isCancelled()) break;
    const batch = items.slice(i, i + limit);
    const batchResults = await Promise.all(batch.map(worker));
    results.push(...batchResults);
  }
  return results;
}

function useIsTwoColGrid(): boolean {
  const [twoCol, setTwoCol] = useState<boolean>(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(min-width: 1024px)").matches
      : true,
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 1024px)");
    const onChange = () => setTwoCol(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  return twoCol;
}

function availabilityClass(status: FileAvailability): string {
  switch (status) {
    case "available":
      return "border-verdigris-rule bg-verdigris-wash text-verdigris";
    case "modified":
      return "border-ochre-rule bg-ochre-wash text-ochre";
    case "missing":
      return "border-cinnabar-rule bg-cinnabar-wash text-cinnabar";
    default:
      return "border-cobalt-rule bg-cobalt-wash text-cobalt-ink";
  }
}

interface LibraryAssetCardProps {
  asset: ReusableAsset;
  index: number;
  virtualized: boolean;
  diskStatus: FileAvailability;
  category: MemoryCategory | undefined;
  isVerifying: boolean;
  isBusy: boolean;
  readOnly: boolean;
  originProject: Project | null;
  outrankedInfo: { winnerId: Uuid; winnerPreview: string | null } | null;
  isSelected: boolean;
  pathCopied: boolean;
  snippetCopied: boolean;
  onToggleSelection: (id: Uuid) => void;
  onVerifyDisk: (asset: ReusableAsset) => void;
  onLocateIn3D: (memoryId: Uuid) => void;
  onCopy: (key: string, text: string) => void;
  onMoveSingle: (asset: ReusableAsset) => void;
  onRelink: (asset: ReusableAsset) => void;
  onRetire: (asset: ReusableAsset) => void;
}

const LibraryAssetCard = memo(function LibraryAssetCard({
  asset,
  index,
  virtualized,
  diskStatus,
  category,
  isVerifying,
  isBusy,
  readOnly,
  originProject,
  outrankedInfo,
  isSelected,
  pathCopied,
  snippetCopied,
  onToggleSelection,
  onVerifyDisk,
  onLocateIn3D,
  onCopy,
  onMoveSingle,
  onRelink,
  onRetire,
}: LibraryAssetCardProps) {
  const { t } = useTranslation();
  const isOcr = category === "ocr";
  const isUnsortedAsset = isUnsortedProjectName(asset.origin_project_name);
  const pathCopyKey = `${asset.memory_id}:path`;
  const snippetCopyKey = `${asset.memory_id}:snippet`;
  const locationLabel = formatSourceLocation(asset.location, t);

  return (
    <article
      style={virtualized ? undefined : staggerStyle(index, 24, 8)}
      className={`${
        virtualized ? "" : "cobalt-stagger-item"
      } flex flex-col justify-between rounded-[2px] border p-4 transition-colors hover:border-rule-strong ${
        isSelected
          ? "border-cobalt-rule bg-cobalt-wash/25"
          : outrankedInfo
            ? "border-ochre-rule/75 bg-surface/90"
            : "border-rule bg-surface"
      }`}
    >
      <div className="space-y-3">
        {/* Top meta row */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            title={isUnsortedAsset ? t("unsorted.explanation") : undefined}
            className="flex min-w-0 items-center gap-2 font-mono text-[11px] text-bone-muted"
          >
            <button
              type="button"
              onClick={() => onToggleSelection(asset.memory_id)}
              aria-pressed={isSelected}
              aria-label={t("unsorted.selectMemoryAria")}
              className="shrink-0 text-bone-subtle transition-colors hover:text-bone"
            >
              {isSelected ? (
                <CheckSquare size={14} className="text-cobalt-ink" aria-hidden />
              ) : (
                <Square size={14} aria-hidden />
              )}
            </button>
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-[1px]"
              style={{
                backgroundColor: resolveProjectColorByName(
                  asset.origin_project_name,
                  asset.origin_project_color,
                ),
              }}
            />
            {!asset.origin_project_id ? (
              <Globe size={11} className="shrink-0 text-bone-subtle" aria-hidden />
            ) : isUnsortedAsset ? (
              <Inbox size={11} className="shrink-0 text-bone-subtle" aria-hidden />
            ) : isCodeProject(originProject) ? (
              <FolderCode size={11} className="shrink-0 text-bone-subtle" aria-hidden />
            ) : (
              <Folder size={11} className="shrink-0 text-bone-subtle" aria-hidden />
            )}
            <span
              className={`truncate font-medium ${
                isUnsortedAsset ? "text-bone-subtle italic" : "text-bone"
              }`}
            >
              {asset.origin_project_name ?? t("brain.globalScope")}
            </span>
            <span className="rounded-[2px] border border-rule bg-surface-2 px-1.5 py-0.5 text-[10px] uppercase text-bone-muted">
              {asset.source_type}
            </span>
            {isOcr && (
              <span
                title={t("ocr.badgeTooltip")}
                className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-cobalt-rule bg-cobalt-wash px-1.5 py-0.5 text-[10px] uppercase text-cobalt-ink"
              >
                <ScanText size={10} aria-hidden />
                {t("ocr.badge")}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <span
              className={`inline-flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] ${
                diskStatus === "modified" ? "font-medium" : "uppercase"
              } ${availabilityClass(diskStatus)}`}
            >
              {diskStatus === "modified" ? (
                <AlertTriangle size={10} aria-hidden />
              ) : (
                <FileCheck2 size={10} aria-hidden />
              )}
              {diskStatus === "modified"
                ? t("inspector.fileChangedSinceSaved")
                : t(`availability.${diskStatus}`)}
            </span>
            {asset.source_doc_id && (
              <button
                type="button"
                disabled={isVerifying}
                onClick={() => onVerifyDisk(asset)}
                title={t("library.verifyNow")}
                className="rounded-[2px] border border-rule bg-void p-1 text-bone-subtle hover:border-rule-strong hover:text-bone disabled:opacity-45"
              >
                <RefreshCw
                  size={10}
                  className={isVerifying ? "animate-spin" : ""}
                  aria-hidden
                />
              </button>
            )}
          </div>
        </div>

        {/* Outdated precedence banner (`SearchHit.outranked_by`) */}
        {outrankedInfo && (
          <OutdatedHitBanner
            outrankedById={outrankedInfo.winnerId}
            winnerPreview={outrankedInfo.winnerPreview}
            onOpenWinner={onLocateIn3D}
          />
        )}

        {/* Summary */}
        <p className="text-sm leading-relaxed text-bone">{asset.summary}</p>

        {/* File path & exact source location if linked */}
        {(asset.file_path || locationLabel) && (
          <div className="flex items-center gap-2 rounded-[2px] border border-rule bg-void px-2.5 py-1.5 font-mono text-[11px] text-bone-muted">
            {asset.file_path && (
              <span title={asset.file_path} className="min-w-0 flex-1 truncate">
                {asset.file_path}
              </span>
            )}
            {locationLabel && (
              <span
                title={t("sourceLocation.tooltip")}
                className="shrink-0 rounded-[2px] border border-rule bg-surface-2 px-1.5 py-0.5 text-[10px] tabular-nums text-bone"
              >
                {locationLabel}
              </span>
            )}
          </div>
        )}

        {/* Snippet preview */}
        {asset.snippet && (
          <pre className="max-h-24 overflow-x-auto overflow-y-auto rounded-[2px] border border-rule bg-void p-2.5 font-mono text-[11px] leading-relaxed text-bone-muted">
            {asset.snippet}
          </pre>
        )}
      </div>

      {/* Stats & Actions footer */}
      <div className="mt-4 space-y-2.5 border-t border-rule pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
          <span className="inline-flex items-center gap-1 text-pulse-reuse">
            <Repeat size={12} aria-hidden />
            {t("library.reuses", { count: asset.reuse_count })}
          </span>
          <span className="text-verdigris">
            {t("library.tokensSaved", {
              count: asset.output_tokens_saved,
            })}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {asset.file_path && (
            <button
              type="button"
              onClick={() => onCopy(pathCopyKey, asset.file_path ?? "")}
              className="inline-flex items-center gap-1 rounded-[2px] border border-rule-strong bg-surface-2 px-2 py-1 font-mono text-[10px] text-bone-muted hover:border-cobalt-ink/60 hover:text-bone"
            >
              {pathCopied ? (
                <Check size={11} className="text-verdigris" aria-hidden />
              ) : (
                <Copy size={11} aria-hidden />
              )}
              {pathCopied ? t("common.copied") : t("library.copyPath")}
            </button>
          )}

          <button
            type="button"
            onClick={() => onCopy(snippetCopyKey, asset.snippet ?? asset.summary)}
            className="inline-flex items-center gap-1 rounded-[2px] border border-rule-strong bg-surface-2 px-2 py-1 font-mono text-[10px] text-bone-muted hover:border-cobalt-ink/60 hover:text-bone"
          >
            {snippetCopied ? (
              <Check size={11} className="text-verdigris" aria-hidden />
            ) : (
              <Code2 size={11} aria-hidden />
            )}
            {snippetCopied ? t("common.copied") : t("library.copySnippet")}
          </button>

          <button
            type="button"
            onClick={() => onLocateIn3D(asset.memory_id)}
            className="inline-flex items-center gap-1 rounded-[2px] border border-cobalt-rule bg-cobalt-wash px-2 py-1 font-mono text-[10px] text-cobalt-ink hover:bg-cobalt hover:text-bone"
          >
            <Compass size={11} aria-hidden />
            {t("library.locate3D")}
          </button>

          <button
            type="button"
            disabled={readOnly || isBusy}
            onClick={() => onMoveSingle(asset)}
            className="inline-flex items-center gap-1 rounded-[2px] border border-rule-strong bg-surface-2 px-2 py-1 font-mono text-[10px] text-bone-muted transition-colors hover:border-cobalt-ink/60 hover:text-bone disabled:opacity-45"
          >
            <FolderInput size={11} aria-hidden />
            {t("folders.moveAction")}
          </button>

          {asset.source_doc_id && (
            <button
              type="button"
              disabled={readOnly || isBusy}
              onClick={() => onRelink(asset)}
              className="inline-flex items-center gap-1 rounded-[2px] border border-rule-strong bg-surface-2 px-2 py-1 font-mono text-[10px] text-bone-muted hover:border-ochre-rule hover:text-ochre disabled:opacity-45"
            >
              <FolderSync size={11} aria-hidden />
              {t("library.relink")}
            </button>
          )}

          <button
            type="button"
            disabled={readOnly || isBusy}
            onClick={() => onRetire(asset)}
            className="ml-auto inline-flex items-center gap-1 rounded-[2px] border border-cinnabar-rule/70 bg-cinnabar-wash/60 px-2 py-1 font-mono text-[10px] text-cinnabar hover:bg-cinnabar hover:text-bone disabled:opacity-45"
          >
            {isBusy ? (
              <Loader2 size={11} className="animate-spin" aria-hidden />
            ) : (
              <Trash2 size={11} aria-hidden />
            )}
            {t("library.retire")}
          </button>
        </div>
      </div>
    </article>
  );
});

export function LibraryView() {
  const { t } = useTranslation();
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const gridWrapperRef = useRef<HTMLDivElement | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const isTwoCol = useIsTwoColGrid();

  const { assets, filter, loading, storeError, loadLibrary } = useLibraryStore(
    useShallow((s) => ({
      assets: s.assets,
      filter: s.filter,
      loading: s.loading,
      storeError: s.error,
      loadLibrary: s.loadLibrary,
    })),
  );

  const readOnly = useSettingsStore((s) => s.settings.read_only);
  const { graphNodes, nodeById, loadGraph } = useMemoryStore(
    useShallow((s) => ({
      graphNodes: s.graph?.nodes,
      nodeById: s.nodeById,
      loadGraph: s.loadGraph,
    })),
  );
  const openSettingsSection = useUiStore((s) => s.openSettingsSection);
  const pushThemeToast = useThemeStore((s) => s.pushThemeToast);

  const [projects, setProjects] = useState<ProjectStats[]>([]);
  const [searchInput, setSearchInput] = useState(filter.query ?? "");
  const [verifiedMap, setVerifiedMap] = useState<Record<string, FileAvailability>>({});
  const [fetchedCategories, setFetchedCategories] = useState<Record<string, MemoryCategory>>({});
  const [verifyingIds, setVerifyingIds] = useState<ReadonlySet<string>>(new Set());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [selectedAssetIds, setSelectedAssetIds] = useState<ReadonlySet<Uuid>>(() => new Set());
  const [moveTarget, setMoveTarget] = useState<
    | { mode: "single"; asset: ReusableAsset }
    | { mode: "bulk"; assets: ReusableAsset[] }
    | null
  >(null);
  const [createFolderOpen, setCreateFolderOpen] = useState(false);
  const [outrankedMap, setOutrankedMap] = useState<
    Record<Uuid, { winnerId: Uuid; winnerPreview: string | null }>
  >({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [error, setError] = useState<DisplayError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Promote file to reusable state
  const [promoteProjectId, setPromoteProjectId] = useState<string>("__global__");
  const [promoteSummary, setPromoteSummary] = useState("");
  const [promoting, setPromoting] = useState(false);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    };
  }, []);

  const flashNotice = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null);
      noticeTimerRef.current = null;
    }, 3000);
  }, []);

  const flashCopied = useCallback((key: string) => {
    setCopiedKey(key);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
      copiedTimerRef.current = null;
    }, 1800);
  }, []);

  const loadProjects = useCallback(async () => {
    try {
      const list = await backendCall("list_projects", { include_archived: false });
      setProjects(list);
    } catch {
      // Optional filter list
    }
  }, []);

  useEffect(() => {
    void loadProjects();
    void loadLibrary();
  }, [loadLibrary, loadProjects]);

  const verifyAssetOnDisk = useCallback(async (asset: ReusableAsset) => {
    if (!asset.source_doc_id) {
      setVerifiedMap((prev) => ({ ...prev, [asset.memory_id]: "snippet_only" }));
      return;
    }
    setVerifyingIds((prev) => new Set(prev).add(asset.memory_id));
    try {
      const status = await backendCall("verify_source_document", { id: asset.source_doc_id });
      setVerifiedMap((prev) => ({ ...prev, [asset.memory_id]: status }));
    } catch {
      // Keep backend-reported availability on error
    } finally {
      setVerifyingIds((prev) => {
        const next = new Set(prev);
        next.delete(asset.memory_id);
        return next;
      });
    }
  }, []);

  // Automatically verify disk status via `verify_source_document` with bounded IPC concurrency
  useEffect(() => {
    const withDocs = assets.filter((a) => a.source_doc_id !== null);
    if (withDocs.length === 0) return;

    let cancelled = false;
    void mapWithConcurrency(
      withDocs,
      IPC_BATCH_CONCURRENCY,
      async (asset) => {
        if (!asset.source_doc_id) return null;
        try {
          const status = await backendCall("verify_source_document", { id: asset.source_doc_id });
          return [asset.memory_id, status] as const;
        } catch {
          return null;
        }
      },
      () => cancelled,
    ).then((pairs) => {
      if (cancelled) return;
      const updates: Record<string, FileAvailability> = {};
      for (const pair of pairs) {
        if (pair) {
          updates[pair[0]] = pair[1];
        }
      }
      if (Object.keys(updates).length > 0) {
        setVerifiedMap((prev) => ({ ...prev, ...updates }));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [assets]);

  // Resolve `SearchHit.outranked_by` markers whenever a library search query is active
  useEffect(() => {
    const trimmed = filter.query?.trim() ?? "";
    if (!trimmed) {
      setOutrankedMap({});
      return;
    }

    let cancelled = false;
    const scope: ProjectScope =
      filter.project_ids.length === 1 && filter.project_ids[0]
        ? { kind: "project", project_id: filter.project_ids[0] }
        : { kind: "all" };

    void backendCall("search_memories", {
      query: trimmed,
      scope,
      branch_id: null,
      top_k: 50,
      include_archived: false,
      filter: {
        source_types: filter.source_types,
        categories: [],
        only_reusable: true,
        min_confidence: null,
      },
      rrf_override: null,
      record_hits: false,
      expand_graph: false,
    })
      .then((res) => {
        if (cancelled) return;
        const contentById = new Map<Uuid, string>();
        for (const hit of res.hits) {
          contentById.set(hit.memory.id, hit.memory.content);
        }
        const next: Record<Uuid, { winnerId: Uuid; winnerPreview: string | null }> = {};
        for (const hit of res.hits) {
          if (hit.outranked_by) {
            next[hit.memory.id] = {
              winnerId: hit.outranked_by,
              winnerPreview:
                contentById.get(hit.outranked_by) ??
                nodeById.get(hit.outranked_by)?.preview ??
                null,
            };
          }
        }
        setOutrankedMap(next);
      })
      .catch(() => {
        if (!cancelled) setOutrankedMap({});
      });

    return () => {
      cancelled = true;
    };
  }, [filter.project_ids, filter.query, filter.source_types, nodeById]);

  // Fallback category lookup for reusable assets not present in the current graph snapshot
  useEffect(() => {
    const missingIds = assets
      .map((a) => a.memory_id)
      .filter((id) => !nodeById.has(id) && !(id in fetchedCategories));
    if (missingIds.length === 0) return;

    let cancelled = false;
    void mapWithConcurrency(
      missingIds,
      IPC_BATCH_CONCURRENCY,
      async (id) => {
        try {
          const mem = await backendCall("get_memory", { id });
          return [id, mem.category] as const;
        } catch {
          return null;
        }
      },
      () => cancelled,
    ).then((pairs) => {
      if (cancelled) return;
      const updates: Record<string, MemoryCategory> = {};
      for (const pair of pairs) {
        if (pair) {
          updates[pair[0]] = pair[1];
        }
      }
      if (Object.keys(updates).length > 0) {
        setFetchedCategories((prev) => ({ ...prev, ...updates }));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [assets, fetchedCategories, nodeById]);

  const handlePromotePaths = useCallback(
    async (paths: string[]) => {
      if (readOnly || paths.length === 0) return;
      setPromoting(true);
      setError(null);
      try {
        const projectId = promoteProjectId === "__global__" ? null : promoteProjectId;
        const summary = promoteSummary.trim() || null;
        for (const path of paths) {
          await backendCall("promote_file_to_reusable", {
            path,
            project_id: projectId,
            summary: paths.length === 1 ? summary : null,
          });
        }
        setPromoteSummary("");
        await Promise.all([loadLibrary(), loadGraph()]);
        flashNotice(t("library.promotedNotice", { count: paths.length }));
      } catch (err: unknown) {
        setError(toDisplayError(err, t, "promote_file_to_reusable"));
      } finally {
        setPromoting(false);
      }
    },
    [flashNotice, loadGraph, loadLibrary, promoteProjectId, promoteSummary, readOnly, t],
  );

  const { isDragging } = useFileDrop((paths) => {
    void handlePromotePaths(paths);
  }, !readOnly);

  const handlePickAndPromote = async () => {
    if (readOnly) return;
    const selected = await pickSinglePath({
      title: t("library.promoteDialogTitle"),
    });
    if (selected) {
      await handlePromotePaths([selected]);
    }
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void loadLibrary({ query: searchInput.trim() || null, offset: 0 });
  };

  const toggleSourceType = (st: SourceType) => {
    const exists = filter.source_types.includes(st);
    const next = exists
      ? filter.source_types.filter((x) => x !== st)
      : [...filter.source_types, st];
    void loadLibrary({ source_types: next, offset: 0 });
  };

  const toggleProject = (projectId: Uuid) => {
    const exists = filter.project_ids.includes(projectId);
    const next = exists
      ? filter.project_ids.filter((x) => x !== projectId)
      : [...filter.project_ids, projectId];
    void loadLibrary({ project_ids: next, offset: 0 });
  };

  const toggleAvailability = (avail: FileAvailability) => {
    const exists = filter.availability.includes(avail);
    const next = exists
      ? filter.availability.filter((x) => x !== avail)
      : [...filter.availability, avail];
    void loadLibrary({ availability: next, offset: 0 });
  };

  const handleResetFilters = () => {
    setSearchInput("");
    void loadLibrary({
      query: null,
      source_types: [],
      project_ids: [],
      availability: [],
      offset: 0,
    });
  };

  const handleCopy = useCallback(
    (key: string, text: string) => {
      void copyToClipboard(text).then((ok) => {
        if (ok) {
          flashCopied(key);
        }
      });
    },
    [flashCopied],
  );

  const handleLocateIn3D = useCallback((memoryId: Uuid) => {
    focusNodes([memoryId]);
  }, []);

  const handleMoveSingle = useCallback((asset: ReusableAsset) => {
    setMoveTarget({ mode: "single", asset });
  }, []);

  const handleVerifyDisk = useCallback(
    (asset: ReusableAsset) => {
      void verifyAssetOnDisk(asset);
    },
    [verifyAssetOnDisk],
  );

  const handleRelink = useCallback(
    (asset: ReusableAsset) => {
      if (readOnly || !asset.source_doc_id) return;
      const sourceDocId = asset.source_doc_id;
      void (async () => {
        const newPath = await pickSinglePath({
          title: t("library.relinkDialogTitle"),
          defaultPath: asset.file_path ?? undefined,
        });
        if (!newPath) return;

        setBusyId(asset.memory_id);
        setError(null);
        try {
          await backendCall("relink_source_document", {
            source_doc_id: sourceDocId,
            new_path: newPath,
          });
          await loadLibrary();
          const status = await backendCall("verify_source_document", { id: sourceDocId });
          setVerifiedMap((prev) => ({ ...prev, [asset.memory_id]: status }));
          flashNotice(t("library.relinkedNotice"));
        } catch (err: unknown) {
          setError(toDisplayError(err, t, "relink_source_document"));
        } finally {
          setBusyId(null);
        }
      })();
    },
    [flashNotice, loadLibrary, readOnly, t],
  );

  const handleRetire = useCallback(
    (asset: ReusableAsset) => {
      if (readOnly) return;
      void (async () => {
        setBusyId(asset.memory_id);
        setError(null);
        try {
          await backendCall("patch_memory", {
            id: asset.memory_id,
            patch: { is_reusable: false },
          });
          await Promise.all([loadLibrary(), loadGraph()]);
          flashNotice(t("library.retiredNotice"));
        } catch (err: unknown) {
          setError(toDisplayError(err, t, "patch_memory"));
        } finally {
          setBusyId(null);
        }
      })();
    },
    [flashNotice, loadGraph, loadLibrary, readOnly, t],
  );

  const handleConfirmMoveToFolder = async (
    targetProjectId: Uuid | null,
    targetName: string,
  ) => {
    if (readOnly || !moveTarget) return;
    setError(null);

    const request =
      moveTarget.mode === "single"
        ? {
            ...(moveTarget.asset.source_doc_id
              ? { source_doc_ids: [moveTarget.asset.source_doc_id] }
              : { memory_ids: [moveTarget.asset.memory_id] }),
            project_id: targetProjectId,
          }
        : {
            ...buildMoveSelectionSummary(
              moveTarget.assets.map((a) => ({
                id: a.memory_id,
                source_doc_id: a.source_doc_id,
              })),
              graphNodes,
            ).request,
            project_id: targetProjectId,
          };

    const report = await backendCall("move_to_project", request);
    const wasBulk = moveTarget.mode === "bulk";
    setMoveTarget(null);
    if (wasBulk) {
      setSelectedAssetIds(new Set());
    }
    await Promise.all([loadLibrary(), loadProjects(), loadGraph()]);
    pushThemeToast({
      kind: "saved",
      message: formatMoveReportToast(report, targetName, t),
    });
  };

  const { regular: regularProjects, unsorted: unsortedProject } = useMemo(
    () => splitProjects(projects),
    [projects],
  );

  const projectById = useMemo(
    () => new Map(projects.map((p) => [p.project.id, p.project])),
    [projects],
  );

  const unsortedFilterActive = Boolean(
    unsortedProject && filter.project_ids.includes(unsortedProject.project.id),
  );

  const projectOptions = useMemo<SelectOption<string>[]>(() => {
    return [
      { value: GLOBAL_PROJECT_SENTINEL, label: t("brain.globalScope") },
      ...regularProjects.map((p) => ({
        value: p.project.id,
        label: p.project.name,
      })),
    ];
  }, [regularProjects, t]);

  const availableSourceTypes = useMemo(() => {
    const present = new Set<SourceType>(assets.map((a) => a.source_type));
    for (const s of filter.source_types) present.add(s);
    return SOURCE_TYPES.filter((st) => present.has(st));
  }, [assets, filter.source_types]);

  const hasActiveFilters =
    Boolean(filter.query) ||
    filter.source_types.length > 0 ||
    filter.project_ids.length > 0 ||
    filter.availability.length > 0;

  const displayedAssets = useMemo(() => {
    if (filter.availability.length === 0) return assets;
    return assets.filter((a) => {
      const status = verifiedMap[a.memory_id] ?? a.availability;
      return filter.availability.includes(status);
    });
  }, [assets, filter.availability, verifiedMap]);

  // Prune selection when displayed assets change
  useEffect(() => {
    const valid = new Set(displayedAssets.map((a) => a.memory_id));
    setSelectedAssetIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<Uuid>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [displayedAssets]);

  const selectedAssetsList = useMemo(
    () => displayedAssets.filter((a) => selectedAssetIds.has(a.memory_id)),
    [displayedAssets, selectedAssetIds],
  );

  const allDisplayedSelected =
    displayedAssets.length > 0 && selectedAssetsList.length === displayedAssets.length;

  const toggleAssetSelection = useCallback((id: Uuid) => {
    setSelectedAssetIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const gridColumns = isTwoCol ? 2 : 1;
  const assetRowCount = Math.ceil(displayedAssets.length / gridColumns);
  const virtualGrid = useVirtualList({
    rowCount: assetRowCount,
    estimateRowHeight: 260,
    gap: 14,
    overscan: 3,
    threshold: 12,
    scrollElementRef: scrollContainerRef,
    listOffsetRef: gridWrapperRef,
    resetKey: gridColumns,
  });

  const toggleSelectAllDisplayed = () => {
    if (allDisplayedSelected) {
      setSelectedAssetIds(new Set());
    } else {
      setSelectedAssetIds(new Set(displayedAssets.map((a) => a.memory_id)));
    }
  };

  const moveDialogInfo = useMemo(() => {
    if (!moveTarget) return { banner: null as string | null, fileName: null as string | null };
    if (moveTarget.mode === "single") {
      if (!moveTarget.asset.source_doc_id) {
        return { banner: null, fileName: null };
      }
      const fragments = countDocumentFragments(graphNodes, moveTarget.asset.source_doc_id);
      return {
        banner: t("folders.moveWholeDocumentNotice", { count: fragments }),
        fileName: extractFileName(moveTarget.asset.file_path),
      };
    }
    const summary = buildMoveSelectionSummary(
      moveTarget.assets.map((a) => ({ id: a.memory_id, source_doc_id: a.source_doc_id })),
      graphNodes,
    );
    if (summary.sourceDocIds.length === 0) {
      return { banner: null, fileName: null };
    }
    if (summary.sourceDocIds.length === 1 && summary.standaloneMemoryIds.length === 0) {
      return {
        banner: t("folders.moveWholeDocumentNotice", { count: summary.documentFragmentsCount }),
        fileName: null,
      };
    }
    if (summary.standaloneMemoryIds.length === 0) {
      return {
        banner: t("folders.moveWholeDocumentsNotice", {
          docs: summary.sourceDocIds.length,
          fragments: summary.documentFragmentsCount,
        }),
        fileName: null,
      };
    }
    return {
      banner: t("folders.moveMixedSelectionNotice", {
        docs: summary.sourceDocIds.length,
        fragments: summary.documentFragmentsCount,
        standalone: summary.standaloneMemoryIds.length,
      }),
      fileName: null,
    };
  }, [graphNodes, moveTarget, t]);

  return (
    <div ref={scrollContainerRef} className="relative h-full overflow-y-auto bg-void p-6 lg:p-8">
      {/* Full-pane drop overlay */}
      {isDragging && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-void/80 backdrop-blur-xs">
          <div className="flex flex-col items-center gap-3 rounded-[2px] border-2 border-dashed border-cobalt bg-cobalt-wash/90 px-10 py-8 text-center">
            <Upload size={28} className="text-cobalt-ink" aria-hidden />
            <div className="text-lg font-semibold tracking-tight text-bone">
              {t("library.dropOverlayTitle")}
            </div>
            <p className="text-xs text-bone-muted">{t("library.dropOverlayHint")}</p>
          </div>
        </div>
      )}

      <div className="mx-auto max-w-6xl space-y-6">
        {/* Header */}
        <header className="flex flex-wrap items-end justify-between gap-4 border-b border-rule pb-5">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-semibold tracking-tight text-bone sm:text-3xl">
                {t("library.title")}
              </h1>
            </div>
            <p className="mt-1.5 text-sm text-bone-muted">{t("library.subtitle")}</p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadLibrary()}
              className="inline-flex items-center gap-1.5 rounded-[2px] border border-rule-strong bg-surface px-3 py-1.5 font-mono text-xs text-bone-muted transition-colors hover:border-cobalt-ink/60 hover:text-bone disabled:opacity-45"
            >
              <RefreshCw size={12} className={loading ? "animate-spin" : ""} aria-hidden />
              {t("common.refresh")}
            </button>
          </div>
        </header>

        {/* Feedback banners */}
        {readOnly && (
          <div className="flex items-center gap-2 rounded-[2px] border border-ochre-rule bg-ochre-wash px-4 py-2.5 text-xs text-ochre">
            <ShieldAlert size={14} className="shrink-0" aria-hidden />
            <span>{t("inspector.readOnlyNotice")}</span>
          </div>
        )}
        <ErrorAlert
          error={error ?? storeError}
          actions={
            isOcrNotInstalledMessage(error ?? storeError) ? (
              <button
                type="button"
                onClick={() => openSettingsSection("ocr", { autoInstall: true })}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt px-2.5 py-1 font-mono text-[11px] font-semibold text-bone transition-colors hover:bg-cobalt-bright"
              >
                <ScanText size={11} aria-hidden />
                {t("ocr.installAction")}
              </button>
            ) : undefined
          }
        />
        {notice && (
          <div className="flex items-center gap-2 rounded-[2px] border border-verdigris-rule bg-verdigris-wash px-4 py-2.5 font-mono text-xs text-verdigris">
            <Check size={13} aria-hidden />
            <span>{notice}</span>
          </div>
        )}

        {/* Promote file / Drag & Drop zone */}
        <section className="rounded-[2px] border border-dashed border-rule-strong bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[2px] border border-cobalt-rule bg-cobalt-wash text-cobalt-ink">
                <FilePlus2 size={16} aria-hidden />
              </div>
              <div>
                <div className="text-sm font-medium text-bone">{t("library.promoteTitle")}</div>
                <p className="text-xs text-bone-muted">{t("library.promoteDesc")}</p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Select<string>
                value={promoteProjectId}
                options={projectOptions}
                size="sm"
                className="w-40"
                disabled={readOnly || promoting}
                ariaLabel={t("library.originProject")}
                onChange={setPromoteProjectId}
              />
              <input
                type="text"
                value={promoteSummary}
                onChange={(e) => setPromoteSummary(e.target.value)}
                disabled={readOnly || promoting}
                placeholder={t("library.promoteSummaryPlaceholder")}
                className="h-7 w-52 rounded-[2px] border border-rule-strong bg-void px-2.5 text-xs text-bone placeholder:text-bone-subtle focus:border-cobalt-ink focus:outline-none disabled:opacity-45"
              />
              <button
                type="button"
                disabled={readOnly || promoting}
                onClick={() => void handlePickAndPromote()}
                className="inline-flex h-7 items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt px-3 font-mono text-[11px] font-semibold text-bone transition-colors hover:bg-cobalt-bright disabled:opacity-45"
              >
                {promoting ? (
                  <Loader2 size={12} className="animate-spin" aria-hidden />
                ) : (
                  <Upload size={12} aria-hidden />
                )}
                {t("library.promoteButton")}
              </button>
            </div>
          </div>
        </section>

        {/* Hybrid Search & Filter Controls */}
        <section className="space-y-3 rounded-[2px] border border-rule bg-surface p-4">
          <form onSubmit={handleSearchSubmit} className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[220px]">
              <Search
                size={14}
                className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-bone-subtle"
                aria-hidden
              />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={t("library.searchPlaceholder")}
                className="h-9 w-full rounded-[2px] border border-rule-strong bg-void pr-3 pl-9 text-xs text-bone placeholder:text-bone-subtle focus:border-cobalt-ink focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="inline-flex h-9 items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt px-4 font-mono text-xs font-semibold text-bone transition-colors hover:bg-cobalt-bright disabled:opacity-45"
            >
              <Search size={12} aria-hidden />
              {t("library.searchButton")}
            </button>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="inline-flex h-9 items-center gap-1.5 rounded-[2px] border border-rule-strong bg-surface-2 px-3 font-mono text-xs text-bone-muted hover:text-bone"
              >
                <RotateCcw size={12} aria-hidden />
                {t("filterDock.reset")}
              </button>
            )}
          </form>

          {/* Filter chips */}
          <div className="space-y-2.5 border-t border-rule pt-3 text-xs">
            {/* Folders & Projects */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="w-24 shrink-0 font-mono text-[10px] uppercase tracking-[0.12em] text-bone-subtle">
                {t("filterDock.projects")}
              </span>
              {regularProjects.map(({ project }) => {
                const active = filter.project_ids.includes(project.id);
                return (
                  <button
                    key={project.id}
                    type="button"
                    onClick={() => toggleProject(project.id)}
                    aria-pressed={active}
                    className={`inline-flex items-center gap-1.5 rounded-[2px] border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                      active
                        ? "border-cobalt-rule bg-cobalt-wash text-bone"
                        : "border-rule bg-void text-bone-muted hover:border-rule-strong hover:text-bone"
                    }`}
                  >
                    <span
                      className="h-2 w-2 rounded-[1px]"
                      style={{ backgroundColor: project.color_hex }}
                    />
                    {isCodeProject(project) ? (
                      <FolderCode size={10} className="shrink-0 opacity-80" aria-hidden />
                    ) : (
                      <Folder size={10} className="shrink-0 opacity-80" aria-hidden />
                    )}
                    <span>{project.name}</span>
                  </button>
                );
              })}
              {unsortedProject && (
                <button
                  type="button"
                  onClick={() => toggleProject(unsortedProject.project.id)}
                  aria-pressed={unsortedFilterActive}
                  title={t("unsorted.explanation")}
                  className={`inline-flex items-center gap-1.5 rounded-[2px] border border-dashed px-2 py-0.5 font-mono text-[11px] transition-colors ${
                    unsortedFilterActive
                      ? "border-rule-strong bg-surface-3 text-bone"
                      : "border-rule-strong bg-void/70 text-bone-subtle hover:border-bone-subtle hover:text-bone-muted"
                  }`}
                >
                  <Inbox
                    size={11}
                    style={{ color: UNSORTED_PROJECT_COLOR }}
                    aria-hidden
                  />
                  <span>{UNSORTED_PROJECT_NAME}</span>
                  {unsortedProject.vector_count > 0 && (
                    <span className="inline-flex min-w-[1.2rem] items-center justify-center rounded-[2px] border border-rule-strong bg-surface-2 px-1 py-0.25 text-[9px] font-semibold tabular-nums text-bone-muted">
                      {unsortedProject.vector_count}
                    </span>
                  )}
                </button>
              )}
              <button
                type="button"
                disabled={readOnly}
                onClick={() => setCreateFolderOpen(true)}
                className="inline-flex items-center gap-1 rounded-[2px] border border-dashed border-cobalt-rule/70 bg-cobalt-wash/40 px-2 py-0.5 font-mono text-[10px] font-medium text-cobalt-ink transition-colors hover:border-cobalt-rule hover:bg-cobalt-wash disabled:opacity-45"
              >
                <FolderPlus size={10} aria-hidden />
                <span>{t("folders.newFolder")}</span>
              </button>
            </div>

            {/* Availability */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="w-24 shrink-0 font-mono text-[10px] uppercase tracking-[0.12em] text-bone-subtle">
                {t("library.availabilityLabel")}
              </span>
              {AVAILABILITY_OPTIONS.map((avail) => {
                const active = filter.availability.includes(avail);
                return (
                  <button
                    key={avail}
                    type="button"
                    onClick={() => toggleAvailability(avail)}
                    aria-pressed={active}
                    className={`rounded-[2px] border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                      active
                        ? availabilityClass(avail)
                        : "border-rule bg-void text-bone-muted hover:border-rule-strong hover:text-bone"
                    }`}
                  >
                    {t(`availability.${avail}`)}
                  </button>
                );
              })}
            </div>

            {/* Source types */}
            {availableSourceTypes.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="w-24 shrink-0 font-mono text-[10px] uppercase tracking-[0.12em] text-bone-subtle">
                  {t("filterDock.sourceTypes")}
                </span>
                {availableSourceTypes.map((st) => {
                  const active = filter.source_types.includes(st);
                  return (
                    <button
                      key={st}
                      type="button"
                      onClick={() => toggleSourceType(st)}
                      aria-pressed={active}
                      className={`rounded-[2px] border px-2 py-0.5 font-mono text-[10px] uppercase transition-colors ${
                        active
                          ? "border-cobalt-rule bg-cobalt-wash text-cobalt-ink"
                          : "border-rule bg-void text-bone-muted hover:border-rule-strong hover:text-bone"
                      }`}
                    >
                      {st}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Inline Sin clasificar review & bulk-move view when Sin clasificar chip is active */}
        {unsortedProject && unsortedFilterActive && (
          <UnsortedMemoriesPanel
            unsortedProject={unsortedProject}
            regularProjects={regularProjects}
            readOnly={readOnly}
            onMoved={async () => {
              await Promise.all([loadProjects(), loadLibrary()]);
            }}
            onInspectMemory={handleLocateIn3D}
            onClose={() => toggleProject(unsortedProject.project.id)}
          />
        )}

        {/* Multi-select action bar */}
        {selectedAssetsList.length > 0 && (
          <div className="cobalt-panel-enter-up flex flex-wrap items-center justify-between gap-2.5 rounded-[2px] border border-cobalt-rule bg-surface px-4 py-2.5 shadow-[0_8px_24px_rgba(0,0,0,0.45)]">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={toggleSelectAllDisplayed}
                className="inline-flex items-center gap-1.5 rounded-[2px] border border-rule-strong bg-surface-2 px-2 py-1 font-mono text-[11px] text-bone-muted transition-colors hover:border-cobalt-ink/60 hover:text-bone"
              >
                {allDisplayedSelected ? (
                  <CheckSquare size={12} className="text-cobalt-ink" aria-hidden />
                ) : (
                  <Square size={12} aria-hidden />
                )}
                <span>
                  {allDisplayedSelected ? t("unsorted.deselectAll") : t("unsorted.selectAll")}
                </span>
              </button>
              <span className="font-mono text-xs tabular-nums text-bone">
                {t("unsorted.selectedCount", {
                  selected: selectedAssetsList.length,
                  total: displayedAssets.length,
                })}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={readOnly}
                onClick={() => setMoveTarget({ mode: "bulk", assets: selectedAssetsList })}
                className="inline-flex items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt px-3 py-1.5 font-mono text-xs font-semibold text-on-accent transition-colors hover:bg-cobalt-bright disabled:opacity-45"
              >
                <FolderInput size={12} aria-hidden />
                <span>{t("folders.moveSelectionAction")}</span>
              </button>
              <button
                type="button"
                onClick={() => setSelectedAssetIds(new Set())}
                aria-label={t("folders.clearSelection")}
                title={t("folders.clearSelection")}
                className="rounded-[2px] border border-rule-strong bg-surface-2 p-1.5 text-bone-muted hover:text-bone"
              >
                <X size={12} aria-hidden />
              </button>
            </div>
          </div>
        )}

        {/* Results Grid */}
        {loading && displayedAssets.length === 0 ? (
          <div
            className="grid grid-cols-1 gap-3.5 lg:grid-cols-2"
            aria-busy="true"
            aria-label={t("library.loading")}
          >
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="flex flex-col justify-between space-y-4 rounded-[2px] border border-rule bg-surface p-4"
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <Skeleton className="h-4 w-36" />
                    <Skeleton className="h-4 w-20" />
                  </div>
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-4/5" />
                  <Skeleton className="h-14 w-full" />
                </div>
                <div className="flex items-center justify-between border-t border-rule pt-3">
                  <Skeleton className="h-3.5 w-24" />
                  <Skeleton className="h-6 w-28" />
                </div>
              </div>
            ))}
          </div>
        ) : displayedAssets.length === 0 ? (
          <div className="rounded-[2px] border border-rule bg-surface p-10 text-center">
            <p className="text-sm font-medium text-bone">
              {hasActiveFilters ? t("library.empty") : t("library.emptyBrandNew")}
            </p>
            <p className="mx-auto mt-1.5 max-w-md text-xs text-bone-muted">
              {hasActiveFilters ? t("library.emptyFilteredHint") : t("library.emptyHint")}
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="mt-4 inline-flex items-center gap-1.5 rounded-[2px] border border-rule-strong bg-surface-2 px-3 py-1.5 font-mono text-xs text-bone-muted hover:border-cobalt-ink/60 hover:text-bone"
              >
                <RotateCcw size={12} aria-hidden />
                {t("filterDock.reset")}
              </button>
            )}
          </div>
        ) : (
          <div
            ref={gridWrapperRef}
            className="space-y-3.5"
            style={
              virtualGrid.virtualized
                ? {
                    paddingTop: virtualGrid.paddingTop,
                    paddingBottom: virtualGrid.paddingBottom,
                  }
                : undefined
            }
          >
            {Array.from(
              { length: Math.max(0, virtualGrid.endIndex - virtualGrid.startIndex + 1) },
              (_, offsetIdx) => {
                const rowIdx = virtualGrid.startIndex + offsetIdx;
                const startItem = rowIdx * gridColumns;
                const rowAssets = displayedAssets.slice(startItem, startItem + gridColumns);
                return (
                  <div
                    key={rowAssets[0]?.memory_id ?? rowIdx}
                    ref={virtualGrid.virtualized ? virtualGrid.getRowRef(rowIdx) : undefined}
                    className="grid grid-cols-1 gap-3.5 lg:grid-cols-2"
                  >
                    {rowAssets.map((asset, colIdx) => {
                      const idx = startItem + colIdx;
                      const diskStatus = verifiedMap[asset.memory_id] ?? asset.availability;
                      const category =
                        nodeById.get(asset.memory_id)?.category ??
                        fetchedCategories[asset.memory_id];
                      const originProject = asset.origin_project_id
                        ? (projectById.get(asset.origin_project_id) ?? null)
                        : null;
                      const pathCopyKey = `${asset.memory_id}:path`;
                      const snippetCopyKey = `${asset.memory_id}:snippet`;

                      return (
                        <LibraryAssetCard
                          key={asset.memory_id}
                          asset={asset}
                          index={idx}
                          virtualized={virtualGrid.virtualized}
                          diskStatus={diskStatus}
                          category={category}
                          isVerifying={verifyingIds.has(asset.memory_id)}
                          isBusy={busyId === asset.memory_id}
                          readOnly={readOnly}
                          originProject={originProject}
                          outrankedInfo={outrankedMap[asset.memory_id] ?? null}
                          isSelected={selectedAssetIds.has(asset.memory_id)}
                          pathCopied={copiedKey === pathCopyKey}
                          snippetCopied={copiedKey === snippetCopyKey}
                          onToggleSelection={toggleAssetSelection}
                          onVerifyDisk={handleVerifyDisk}
                          onLocateIn3D={handleLocateIn3D}
                          onCopy={handleCopy}
                          onMoveSingle={handleMoveSingle}
                          onRelink={handleRelink}
                          onRetire={handleRetire}
                        />
                      );
                    })}
                  </div>
                );
              },
            )}
          </div>
        )}
      </div>

      {moveTarget && (
        <FolderPickerDialog
          mode="move"
          title={
            moveTarget.mode === "bulk"
              ? t("folders.moveSelectionDialogTitle", { count: moveTarget.assets.length })
              : t("folders.moveAction")
          }
          infoBanner={moveDialogInfo.banner}
          infoFileName={moveDialogInfo.fileName}
          currentProjectId={
            moveTarget.mode === "single" ? moveTarget.asset.origin_project_id : undefined
          }
          initialProjects={projects}
          onConfirm={handleConfirmMoveToFolder}
          onCancel={() => setMoveTarget(null)}
          onFolderCreated={() => void loadProjects()}
        />
      )}

      {createFolderOpen && (
        <CreateFolderDialog
          onClose={() => setCreateFolderOpen(false)}
          onCreated={() => void loadProjects()}
        />
      )}
    </div>
  );
}
