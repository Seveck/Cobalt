import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import { Tooltip, type TooltipContentProps } from "recharts";
import type { NameType, ValueType } from "recharts/types/component/DefaultTooltipContent";
import { formatTokenCount } from "@/lib/format";
import { usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";

const TOOLTIP_OFFSET_PX = 12;
const TOOLTIP_EDGE_PAD_PX = 6;
const DEFAULT_TOOLTIP_SIZE = { width: 168, height: 64 };
const TOOLTIP_EASING = "ease-out";
const TOOLTIP_DURATION_MS = 160;

interface Point {
  x: number;
  y: number;
}

interface Size {
  width: number;
  height: number;
}

interface TooltipSnapshot {
  label?: string | number;
  payload: TooltipContentProps<ValueType, NameType>["payload"];
}

function clampTooltipPosition(
  coord: Point,
  container: Size,
  tooltip: Size,
): Point {
  if (container.width <= 0 || container.height <= 0) {
    return { x: Math.round(coord.x), y: Math.round(coord.y) };
  }

  const maxX = Math.max(
    TOOLTIP_EDGE_PAD_PX,
    container.width - tooltip.width - TOOLTIP_EDGE_PAD_PX,
  );
  const maxY = Math.max(
    TOOLTIP_EDGE_PAD_PX,
    container.height - tooltip.height - TOOLTIP_EDGE_PAD_PX,
  );

  const rawX =
    coord.x + TOOLTIP_OFFSET_PX + tooltip.width <= container.width - TOOLTIP_EDGE_PAD_PX
      ? coord.x + TOOLTIP_OFFSET_PX
      : coord.x - TOOLTIP_OFFSET_PX - tooltip.width;

  const rawY =
    coord.y + TOOLTIP_OFFSET_PX + tooltip.height <= container.height - TOOLTIP_EDGE_PAD_PX
      ? coord.y + TOOLTIP_OFFSET_PX
      : coord.y - TOOLTIP_OFFSET_PX - tooltip.height;

  return {
    x: Math.round(Math.max(TOOLTIP_EDGE_PAD_PX, Math.min(rawX, maxX))),
    y: Math.round(Math.max(TOOLTIP_EDGE_PAD_PX, Math.min(rawY, maxY))),
  };
}

/** Map low-contrast dark cobalt fills to the high-contrast cobalt ink token on dark surfaces. */
function resolveSeriesColor(rawColor: string | undefined): string {
  if (!rawColor) return "var(--color-bone, #ECE9E1)";
  const normalized = rawColor.trim().toLowerCase();
  if (normalized === "#0047ab" || normalized.includes("--color-cobalt")) {
    return "var(--color-cobalt-ink, #79A8FF)";
  }
  return rawColor;
}

export interface ChartTooltipController {
  containerRef: RefObject<HTMLDivElement | null>;
  isActive: boolean;
  canAnimateMove: boolean;
  position: Point | undefined;
  onMeasure: (width: number, height: number) => void;
  syncFromTooltip: (active: boolean, coordinate: Point | undefined, activeKey: string | null) => void;
  dismiss: () => void;
  reset: () => void;
}

/**
 * Tracks the chart's active coordinate (mouse or keyboard), clamps the tooltip
 * inside the chart card, rounds coordinates to whole pixels so WebKitGTK renders
 * crisp text, honors Escape dismissal, and resets state when the chart unmounts.
 */
export function useChartTooltip(): ChartTooltipController {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const coordRef = useRef<Point | null>(null);
  const sizeRef = useRef<Size>(DEFAULT_TOOLTIP_SIZE);
  const wasActiveRef = useRef(false);
  const activeKeyRef = useRef<string | null>(null);
  const dismissedKeyRef = useRef<string | null>(null);

  const [isActive, setIsActive] = useState(false);
  const [canAnimateMove, setCanAnimateMove] = useState(false);
  const [position, setPosition] = useState<Point | undefined>(undefined);

  const getContainerSize = (): Size => {
    const el = containerRef.current;
    return el ? { width: el.clientWidth, height: el.clientHeight } : { width: 0, height: 0 };
  };

  const onMeasure = useCallback((width: number, height: number) => {
    if (width <= 0 || height <= 0) return;
    if (sizeRef.current.width === width && sizeRef.current.height === height) return;
    sizeRef.current = { width, height };
  }, []);

  const syncFromTooltip = useCallback(
    (active: boolean, coordinate: Point | undefined, activeKey: string | null) => {
      if (
        !active ||
        !coordinate ||
        !Number.isFinite(coordinate.x) ||
        !Number.isFinite(coordinate.y)
      ) {
        dismissedKeyRef.current = null;
        activeKeyRef.current = null;
        if (wasActiveRef.current) {
          wasActiveRef.current = false;
          setIsActive(false);
          setCanAnimateMove(false);
        }
        return;
      }

      const key = activeKey ?? `${coordinate.x},${coordinate.y}`;
      if (dismissedKeyRef.current !== null) {
        if (dismissedKeyRef.current === key) {
          if (wasActiveRef.current) {
            wasActiveRef.current = false;
            setIsActive(false);
            setCanAnimateMove(false);
          }
          return;
        }
        dismissedKeyRef.current = null;
      }

      const prevCoord = coordRef.current;
      const coordChanged =
        prevCoord !== null && (prevCoord.x !== coordinate.x || prevCoord.y !== coordinate.y);
      const alreadyActive = wasActiveRef.current;

      coordRef.current = coordinate;
      activeKeyRef.current = key;
      wasActiveRef.current = true;

      const nextPos = clampTooltipPosition(coordinate, getContainerSize(), sizeRef.current);

      setIsActive(true);
      if (!alreadyActive) {
        setCanAnimateMove(false);
      } else if (coordChanged) {
        setCanAnimateMove(true);
      }
      setPosition((prev) =>
        prev && prev.x === nextPos.x && prev.y === nextPos.y ? prev : nextPos,
      );
    },
    [],
  );

  const dismiss = useCallback(() => {
    if (!wasActiveRef.current) return;
    dismissedKeyRef.current =
      activeKeyRef.current ??
      (coordRef.current ? `${coordRef.current.x},${coordRef.current.y}` : "__dismissed__");
    wasActiveRef.current = false;
    setIsActive(false);
    setCanAnimateMove(false);
  }, []);

  const reset = useCallback(() => {
    coordRef.current = null;
    sizeRef.current = DEFAULT_TOOLTIP_SIZE;
    wasActiveRef.current = false;
    activeKeyRef.current = null;
    dismissedKeyRef.current = null;
    setIsActive(false);
    setCanAnimateMove(false);
    setPosition(undefined);
  }, []);

  return {
    containerRef,
    isActive,
    canAnimateMove,
    position,
    onMeasure,
    syncFromTooltip,
    dismiss,
    reset,
  };
}

interface ChartTooltipContentProps extends TooltipContentProps<ValueType, NameType> {
  onMeasure: (width: number, height: number) => void;
  onSync: (active: boolean, coordinate: Point | undefined, activeKey: string | null) => void;
}

function ChartTooltipContent({
  active,
  activeIndex,
  coordinate,
  label,
  payload,
  onMeasure,
  onSync,
}: ChartTooltipContentProps) {
  const { i18n } = useTranslation();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const lastSnapshotRef = useRef<TooltipSnapshot | null>(null);

  const hasContent = Boolean(active && payload && payload.length > 0);
  if (hasContent) {
    lastSnapshotRef.current = { label, payload };
  }

  const snapshot = hasContent ? { label, payload } : lastSnapshotRef.current;

  const coordX = coordinate?.x;
  const coordY = coordinate?.y;
  const activeKey =
    activeIndex !== undefined && activeIndex !== null
      ? String(activeIndex)
      : coordX !== undefined && coordY !== undefined
        ? `${coordX},${coordY}`
        : null;

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (el) {
      onMeasure(el.offsetWidth, el.offsetHeight);
    }
    const point =
      coordX !== undefined &&
      coordY !== undefined &&
      Number.isFinite(coordX) &&
      Number.isFinite(coordY)
        ? { x: coordX, y: coordY }
        : undefined;
    onSync(hasContent, point, activeKey);
  }, [activeKey, coordX, coordY, hasContent, onMeasure, onSync, snapshot]);

  if (!snapshot || !snapshot.payload || snapshot.payload.length === 0) {
    return null;
  }

  return (
    <div
      ref={rootRef}
      className="min-w-[148px] rounded-[2px] border border-rule-strong bg-surface px-3 py-2 text-[13px] leading-snug shadow-[0_10px_28px_rgba(0,0,0,0.65)]"
    >
      {snapshot.label !== undefined && snapshot.label !== "" && (
        <div className="mb-1.5 font-medium text-bone">{String(snapshot.label)}</div>
      )}
      <div className="space-y-1">
        {snapshot.payload.map((entry, idx) => {
          const rawColor =
            entry.color ??
            (entry.payload && typeof entry.payload === "object" && "color" in entry.payload
              ? String((entry.payload as { color?: string }).color ?? "")
              : undefined);
          const color = resolveSeriesColor(rawColor);
          const rawVal = entry.value;
          const numericVal =
            typeof rawVal === "number"
              ? rawVal
              : typeof rawVal === "string"
                ? Number(rawVal)
                : Number.NaN;
          const formattedValue = Number.isFinite(numericVal)
            ? formatTokenCount(numericVal, i18n.language)
            : String(rawVal ?? "");
          const seriesName = entry.name != null ? String(entry.name) : "";

          return (
            <div
              key={`${String(entry.dataKey ?? seriesName)}-${idx}`}
              className="flex items-center justify-between gap-4"
            >
              <span className="flex min-w-0 items-center gap-2 text-bone-muted">
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: color }}
                  aria-hidden
                />
                <span className="truncate">{seriesName}</span>
              </span>
              <span
                className="shrink-0 font-mono font-medium tabular-nums"
                style={{ color }}
              >
                {formattedValue}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface ChartTooltipProps {
  controller: ChartTooltipController;
  cursor?: boolean | Record<string, unknown>;
}

/**
 * Shared crisp Recharts tooltip: integer-rounded positioning, eased 160ms movement
 * and fade in/out, opaque surface, 1px border, 13px text, tabular mono numbers.
 */
export function ChartTooltip({ controller, cursor }: ChartTooltipProps) {
  const prefersReducedMotion = usePrefersReducedMotion();
  const { isActive, dismiss, reset, onMeasure, syncFromTooltip } = controller;

  useEffect(() => () => reset(), [reset]);

  useEffect(() => {
    if (!isActive) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        dismiss();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [dismiss, isActive]);

  const renderContent = useCallback(
    (props: TooltipContentProps<ValueType, NameType>) => (
      <ChartTooltipContent
        {...props}
        onMeasure={onMeasure}
        onSync={syncFromTooltip}
      />
    ),
    [onMeasure, syncFromTooltip],
  );

  const visible = isActive && controller.position !== undefined;

  const transition = prefersReducedMotion
    ? "none"
    : visible
      ? controller.canAnimateMove
        ? `transform ${TOOLTIP_DURATION_MS}ms ${TOOLTIP_EASING}, opacity ${TOOLTIP_DURATION_MS}ms ${TOOLTIP_EASING}, visibility 0s linear 0s`
        : `opacity ${TOOLTIP_DURATION_MS}ms ${TOOLTIP_EASING}, visibility 0s linear 0s`
      : `opacity ${TOOLTIP_DURATION_MS}ms ${TOOLTIP_EASING}, visibility 0s linear ${TOOLTIP_DURATION_MS}ms`;

  const wrapperStyle: CSSProperties = {
    zIndex: 20,
    pointerEvents: "none",
    opacity: visible ? 1 : 0,
    visibility: visible ? "visible" : "hidden",
    transform: controller.position
      ? `translate(${controller.position.x}px, ${controller.position.y}px)`
      : undefined,
    transition,
  };

  return (
    <Tooltip
      position={controller.position}
      useTranslate3d={false}
      isAnimationActive={!prefersReducedMotion}
      animationDuration={TOOLTIP_DURATION_MS}
      animationEasing={TOOLTIP_EASING}
      cursor={cursor ?? { stroke: "var(--color-rule-strong, #363C4A)", strokeWidth: 1 }}
      wrapperStyle={wrapperStyle}
      content={renderContent}
    />
  );
}
