import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import { Tooltip, type MouseHandlerDataParam, type TooltipContentProps } from "recharts";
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
  onMouseMove: (state: MouseHandlerDataParam) => void;
  onMouseLeave: () => void;
  onMeasure: (width: number, height: number) => void;
}

/**
 * Tracks the chart's active coordinate, clamps the tooltip inside the chart card,
 * and rounds coordinates to whole pixels so WebKitGTK renders crisp text.
 */
export function useChartTooltip(): ChartTooltipController {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const coordRef = useRef<Point | null>(null);
  const sizeRef = useRef<Size>(DEFAULT_TOOLTIP_SIZE);
  const wasActiveRef = useRef(false);

  const [isActive, setIsActive] = useState(false);
  const [canAnimateMove, setCanAnimateMove] = useState(false);
  const [position, setPosition] = useState<Point | undefined>(undefined);

  const getContainerSize = (): Size => {
    const el = containerRef.current;
    return el ? { width: el.clientWidth, height: el.clientHeight } : { width: 0, height: 0 };
  };

  const onMouseMove = useCallback((state: MouseHandlerDataParam) => {
    if (!state.isTooltipActive || !state.activeCoordinate) {
      if (wasActiveRef.current) {
        wasActiveRef.current = false;
        setIsActive(false);
        setCanAnimateMove(false);
      }
      return;
    }

    const coord: Point = {
      x: state.activeCoordinate.x,
      y: state.activeCoordinate.y,
    };
    coordRef.current = coord;

    const nextPos = clampTooltipPosition(coord, getContainerSize(), sizeRef.current);
    const alreadyActive = wasActiveRef.current;
    wasActiveRef.current = true;

    setIsActive(true);
    setCanAnimateMove(alreadyActive);
    setPosition((prev) =>
      prev && prev.x === nextPos.x && prev.y === nextPos.y ? prev : nextPos,
    );
  }, []);

  const onMouseLeave = useCallback(() => {
    wasActiveRef.current = false;
    setIsActive(false);
    setCanAnimateMove(false);
  }, []);

  const onMeasure = useCallback((width: number, height: number) => {
    if (width <= 0 || height <= 0) return;
    if (sizeRef.current.width === width && sizeRef.current.height === height) return;
    sizeRef.current = { width, height };

    if (coordRef.current && wasActiveRef.current) {
      const nextPos = clampTooltipPosition(coordRef.current, getContainerSize(), sizeRef.current);
      setPosition((prev) =>
        prev && prev.x === nextPos.x && prev.y === nextPos.y ? prev : nextPos,
      );
    }
  }, []);

  return {
    containerRef,
    isActive,
    canAnimateMove,
    position,
    onMouseMove,
    onMouseLeave,
    onMeasure,
  };
}

interface ChartTooltipContentProps extends TooltipContentProps<ValueType, NameType> {
  onMeasure: (width: number, height: number) => void;
}

function ChartTooltipContent({
  active,
  label,
  payload,
  onMeasure,
}: ChartTooltipContentProps) {
  const { i18n } = useTranslation();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const lastSnapshotRef = useRef<TooltipSnapshot | null>(null);

  if (active && payload && payload.length > 0) {
    lastSnapshotRef.current = { label, payload };
  }

  const snapshot =
    active && payload && payload.length > 0 ? { label, payload } : lastSnapshotRef.current;

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    onMeasure(el.offsetWidth, el.offsetHeight);
  }, [onMeasure, snapshot]);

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

  const transition = prefersReducedMotion
    ? "none"
    : controller.isActive
      ? controller.canAnimateMove
        ? `transform ${TOOLTIP_DURATION_MS}ms ${TOOLTIP_EASING}, opacity ${TOOLTIP_DURATION_MS}ms ${TOOLTIP_EASING}, visibility 0s linear 0s`
        : `opacity ${TOOLTIP_DURATION_MS}ms ${TOOLTIP_EASING}, visibility 0s linear 0s`
      : `opacity ${TOOLTIP_DURATION_MS}ms ${TOOLTIP_EASING}, visibility 0s linear ${TOOLTIP_DURATION_MS}ms`;

  const wrapperStyle: CSSProperties = {
    zIndex: 20,
    pointerEvents: "none",
    opacity: controller.isActive ? 1 : 0,
    visibility: controller.isActive ? "visible" : "hidden",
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
      content={(props) => (
        <ChartTooltipContent {...props} onMeasure={controller.onMeasure} />
      )}
    />
  );
}
