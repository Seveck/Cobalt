import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FileText, StickyNote } from "lucide-react";
import {
  deriveCitationSourceKind,
  deriveCitationTitle,
  deriveMemoryExcerpt,
} from "@/lib/assistant";
import { focusNodes } from "@/lib/focusNodes";
import { resolveProjectColor } from "@/lib/projects";
import { fetchSourceDocPath, getCachedSourceDocPath } from "@/lib/sourceDocCache";
import { useAssistantStore, useMemoryStore } from "@/stores";
import type { AssistantCitation, Project, Uuid } from "@/types/contracts";

export type MemoryCitationVariant = "inline" | "list" | "compact";

interface MemoryCitationChipProps {
  memoryId: Uuid;
  citations?: readonly AssistantCitation[];
  projectMap?: ReadonlyMap<Uuid, Project>;
  variant?: MemoryCitationVariant;
  compact?: boolean;
}

export function MemoryCitationChip({
  memoryId,
  citations,
  projectMap,
  variant,
  compact = false,
}: MemoryCitationChipProps) {
  const { t } = useTranslation();
  const graphNodes = useMemoryStore((s) => s.graph?.nodes);
  const graphProjects = useMemoryStore((s) => s.graph?.projects);
  const hoveringRef = useRef(false);

  const resolvedVariant: MemoryCitationVariant = variant ?? (compact ? "compact" : "inline");
  const normalizedId = memoryId.toLowerCase();

  const node = useMemo(
    () => graphNodes?.find((n) => n.id.toLowerCase() === normalizedId) ?? null,
    [graphNodes, normalizedId],
  );

  const sourceDocId = node?.source_doc_id ?? null;
  const cachedDocPath = sourceDocId ? getCachedSourceDocPath(sourceDocId) : undefined;
  const [fetchedDocPath, setFetchedDocPath] = useState<string | null | undefined>(cachedDocPath);

  useEffect(() => {
    if (!sourceDocId) {
      setFetchedDocPath(undefined);
      return;
    }
    const cached = getCachedSourceDocPath(sourceDocId);
    if (cached !== undefined) {
      setFetchedDocPath(cached);
      return;
    }
    let cancelled = false;
    void fetchSourceDocPath(sourceDocId).then((path) => {
      if (!cancelled) {
        setFetchedDocPath(path);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [sourceDocId]);

  const effectiveDocPath = cachedDocPath !== undefined ? cachedDocPath : fetchedDocPath ?? null;

  const project = useMemo(() => {
    if (!node?.project_id) return null;
    const fromProp = projectMap?.get(node.project_id);
    if (fromProp) return fromProp;
    return graphProjects?.find((stat) => stat.project.id === node.project_id)?.project ?? null;
  }, [graphProjects, node?.project_id, projectMap]);

  const projectColor = resolveProjectColor(project);
  const sourceKind = deriveCitationSourceKind(node);

  const title = useMemo(
    () =>
      deriveCitationTitle({
        memoryId,
        citations,
        graphNodes,
        sourceDocPath: effectiveDocPath,
        maxLen: 52,
        t,
      }),
    [citations, effectiveDocPath, graphNodes, memoryId, t],
  );

  const excerpt = useMemo(
    () => deriveMemoryExcerpt(memoryId, graphNodes, citations),
    [citations, graphNodes, memoryId],
  );

  const clearHover = useCallback(() => {
    if (!hoveringRef.current) return;
    hoveringRef.current = false;
    const mem = useMemoryStore.getState();
    if (mem.hoveredNodeId === memoryId) {
      mem.setHoveredNodeId(null);
    }
    if (mem.highlightedNodeIds.size === 1 && mem.highlightedNodeIds.has(memoryId)) {
      mem.setHighlightedNodeIds([]);
    }
  }, [memoryId]);

  useEffect(() => clearHover, [clearHover]);

  const handleMouseEnter = () => {
    hoveringRef.current = true;
    const mem = useMemoryStore.getState();
    mem.setHoveredNodeId(memoryId);
    mem.setHighlightedNodeIds([memoryId]);
  };

  const handleClick = () => {
    clearHover();
    if (useAssistantStore.getState().fullScreen) {
      useAssistantStore.getState().setFullScreen(false);
    }
    focusNodes([memoryId], {
      mode: "focus",
      navigate: true,
      select: true,
    });
  };

  const tooltipBody =
    excerpt && excerpt !== title
      ? `${title}\n${excerpt.slice(0, 180)}${excerpt.length > 180 ? "…" : ""}`
      : title;
  const tooltip = `${tooltipBody}\n\n${t("assistant.citations.chipTooltip")}`;

  const SourceIcon = sourceKind === "file" ? FileText : StickyNote;

  if (resolvedVariant === "list") {
    const scopeLabel = project
      ? project.name
      : node
        ? t("brain.globalScope")
        : null;

    return (
      <button
        type="button"
        onClick={handleClick}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={clearHover}
        onFocus={handleMouseEnter}
        onBlur={clearHover}
        title={tooltip}
        className="group flex w-full items-center justify-between gap-2 rounded-[2px] border border-rule bg-void/70 px-2 py-1 text-left transition-colors hover:border-cobalt-rule hover:bg-cobalt-wash/55 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <span
            className="h-2 w-2 shrink-0 rounded-[1px]"
            style={{ backgroundColor: projectColor }}
            aria-hidden
          />
          <SourceIcon
            size={11}
            className="shrink-0 text-bone-subtle transition-colors group-hover:text-cobalt-ink"
            aria-hidden
          />
          <span className="truncate text-[11px] font-medium text-bone group-hover:text-bone">
            {title}
          </span>
        </span>
        {scopeLabel && (
          <span className="shrink-0 truncate max-w-[110px] font-mono text-[9px] text-bone-subtle">
            {scopeLabel}
          </span>
        )}
      </button>
    );
  }

  if (resolvedVariant === "compact") {
    return (
      <button
        type="button"
        onClick={handleClick}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={clearHover}
        onFocus={handleMouseEnter}
        onBlur={clearHover}
        title={tooltip}
        className="inline-flex max-w-[230px] items-center gap-1.5 rounded-[2px] border border-rule bg-surface px-1.5 py-0.5 font-mono text-[10px] text-bone-muted transition-colors hover:border-cobalt-rule hover:bg-cobalt-wash hover:text-cobalt-ink focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
      >
        <span
          className="h-1.5 w-1.5 shrink-0 rounded-[1px]"
          style={{ backgroundColor: projectColor }}
          aria-hidden
        />
        <SourceIcon size={10} className="shrink-0 opacity-80" aria-hidden />
        <span className="truncate">{title}</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={clearHover}
      onFocus={handleMouseEnter}
      onBlur={clearHover}
      title={tooltip}
      className="mx-0.5 inline-flex max-w-[210px] items-center gap-1 rounded-[2px] border border-cobalt-rule/75 bg-cobalt-wash/75 px-1.5 py-px align-baseline font-mono text-[10px] leading-tight text-cobalt-ink transition-colors hover:border-cobalt-ink hover:bg-cobalt hover:text-on-accent focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
    >
      <span
        className="h-1.5 w-1.5 shrink-0 rounded-[1px]"
        style={{ backgroundColor: projectColor }}
        aria-hidden
      />
      <span className="truncate">{title}</span>
    </button>
  );
}
