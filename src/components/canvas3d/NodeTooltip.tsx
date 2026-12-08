import { memo, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Folder, FolderCode, Globe, Inbox, Pin, Repeat } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { isCodeProject, isUnsortedProject, resolveProjectColor } from "@/lib/projects";
import { useMemoryStore } from "@/stores";
import type { GraphNode, Project, Uuid } from "@/types/contracts";

export interface TooltipPointer {
  x: number;
  y: number;
}

const TOOLTIP_WIDTH = 288;
const TOOLTIP_HEIGHT = 148;
const TOOLTIP_OFFSET = 16;

export function computeTooltipPosition(
  pointer: TooltipPointer,
  containerWidth: number,
  containerHeight: number,
): { left: number; top: number } {
  const left =
    pointer.x + TOOLTIP_OFFSET + TOOLTIP_WIDTH > containerWidth
      ? Math.max(12, pointer.x - TOOLTIP_WIDTH - TOOLTIP_OFFSET)
      : pointer.x + TOOLTIP_OFFSET;

  const top =
    pointer.y + TOOLTIP_OFFSET + TOOLTIP_HEIGHT > containerHeight
      ? Math.max(12, pointer.y - TOOLTIP_HEIGHT - TOOLTIP_OFFSET)
      : pointer.y + TOOLTIP_OFFSET;

  return { left: Math.round(left), top: Math.round(top) };
}

interface NodeTooltipProps {
  node: GraphNode;
  project: Project | null;
  pointer: TooltipPointer;
  containerWidth: number;
  containerHeight: number;
  tooltipRef?: RefObject<HTMLDivElement | null>;
}

export const NodeTooltip = memo(function NodeTooltip({
  node,
  project,
  pointer,
  containerWidth,
  containerHeight,
  tooltipRef,
}: NodeTooltipProps) {
  const { t } = useTranslation();
  const { left, top } = computeTooltipPosition(pointer, containerWidth, containerHeight);

  return (
    <div
      ref={tooltipRef}
      // Whole-pixel left/top (no translate3d): a GPU-composited layer at fractional
      // offsets renders blurry text in WebKitGTK.
      style={{ left, top }}
      className="pointer-events-none absolute z-30 w-72 rounded-[2px] border border-rule-strong border-t-2 border-t-cobalt bg-surface p-3 shadow-[0_12px_32px_rgba(0,0,0,0.72)]"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className="h-2 w-2 shrink-0 rounded-[1px]"
            style={{ backgroundColor: resolveProjectColor(project) }}
          />
          {!project ? (
            <Globe size={11} className="shrink-0 text-bone-subtle" aria-hidden />
          ) : isUnsortedProject(project) ? (
            <Inbox size={11} className="shrink-0 text-bone-subtle" aria-hidden />
          ) : isCodeProject(project) ? (
            <FolderCode size={11} className="shrink-0 text-bone-subtle" aria-hidden />
          ) : (
            <Folder size={11} className="shrink-0 text-bone-subtle" aria-hidden />
          )}
          <span
            className={`truncate font-mono text-[11px] font-medium ${
              isUnsortedProject(project) ? "text-bone-subtle italic" : "text-bone-muted"
            }`}
          >
            {project ? project.name : t("brain.globalScope")}
          </span>
        </div>

        <span className="shrink-0 rounded-[2px] border border-rule bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] uppercase text-bone-muted">
          {node.source_type}
        </span>
      </div>

      <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-bone">{node.preview}</p>

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
        <span className="rounded-[2px] border border-cobalt-rule bg-cobalt-wash px-1.5 py-0.5 font-medium text-cobalt-ink">
          {t(`categories.${node.category}`)}
        </span>

        {node.is_core_pin && (
          <span className="inline-flex items-center gap-1 rounded-[2px] border border-ochre-rule bg-ochre-wash px-1.5 py-0.5 font-medium text-ochre">
            <Pin size={10} aria-hidden />
            {t("brain.corePin")}
          </span>
        )}

        {node.is_reusable && (
          <span className="inline-flex items-center gap-1 rounded-[2px] border border-pulse-reuse/40 bg-pulse-reuse/15 px-1.5 py-0.5 font-medium text-pulse-reuse">
            <Repeat size={10} aria-hidden />
            {t("brain.reusable")}
          </span>
        )}
      </div>

      <div className="mt-2.5 flex items-center justify-between border-t border-rule pt-2 font-mono text-[10px] tabular-nums text-bone-subtle">
        <span>{t("brain.hits", { count: node.hit_count })}</span>
        <span>{t("brain.tokens", { count: node.chunk_tokens })}</span>
        {/* Shown only when the AI that saved it was not sure: 100 % is the default and says nothing. */}
        {node.confidence < 0.995 && (
          <span className="text-ochre">
            {t("brain.confidence", { value: Math.round(node.confidence * 100) })}
          </span>
        )}
      </div>
    </div>
  );
});

interface CanvasTooltipOverlayProps {
  projectById: ReadonlyMap<Uuid, Project>;
  pointerRef: RefObject<TooltipPointer>;
  containerRef: RefObject<HTMLDivElement | null>;
  tooltipElRef: RefObject<HTMLDivElement | null>;
}

/**
 * Isolated hover tooltip subscriber. Keeps `hoveredNodeId` subscriptions out of
 * `BrainCanvas` so hovering across nodes never re-renders the canvas shell,
 * HUD, or `<Canvas>` wrapper. Subsequent pointer moves reposition the tooltip
 * imperatively via `tooltipElRef` without triggering React renders at all.
 */
export const CanvasTooltipOverlay = memo(function CanvasTooltipOverlay({
  projectById,
  pointerRef,
  containerRef,
  tooltipElRef,
}: CanvasTooltipOverlayProps) {
  const { hoveredNodeId, selectedNodeId, nodeById } = useMemoryStore(
    useShallow((s) => ({
      hoveredNodeId: s.hoveredNodeId,
      selectedNodeId: s.selectedNodeId,
      nodeById: s.nodeById,
    })),
  );

  // The open memory already shows in Memory details: no hover card for it (it also sat
  // half under the panel, placed for the map's width before the panel opened).
  if (!hoveredNodeId || hoveredNodeId === selectedNodeId) return null;
  const node = nodeById.get(hoveredNodeId);
  if (!node) return null;

  const project = node.project_id ? (projectById.get(node.project_id) ?? null) : null;
  const containerWidth = containerRef.current?.clientWidth ?? 800;
  const containerHeight = containerRef.current?.clientHeight ?? 600;

  return (
    <NodeTooltip
      tooltipRef={tooltipElRef}
      node={node}
      project={project}
      pointer={pointerRef.current}
      containerWidth={containerWidth}
      containerHeight={containerHeight}
    />
  );
});
