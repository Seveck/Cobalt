import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";

export interface UseVirtualListOptions {
  /** Total number of rows (for grids, pass `Math.ceil(items.length / columns)`). */
  rowCount: number;
  /** Estimated height in pixels for unmeasured rows. */
  estimateRowHeight: number;
  /** Vertical gap in pixels between rows (matches Tailwind `space-y-*` / `gap-y-*`). */
  gap?: number;
  /** Extra rows rendered above and below the viewport. */
  overscan?: number;
  /**
   * Minimum row count required before virtualization activates.
   * Below this threshold, all rows render naturally with zero spacer overhead.
   */
  threshold?: number;
  /**
   * Scroll container element ref. If omitted, virtualization stays disabled.
   */
  scrollElementRef: RefObject<HTMLElement | null>;
  /**
   * Optional list wrapper ref inside the scroll container (used when header/filter
   * content precedes the list inside the same scrollable viewport).
   */
  listOffsetRef?: RefObject<HTMLElement | null>;
  /**
   * Optional key that clears cached row height measurements whenever the dataset
   * layout or pagination context changes (e.g. grid column count, tab, page offset).
   */
  resetKey?: string | number;
}

export interface VirtualRangeResult {
  virtualized: boolean;
  startIndex: number;
  endIndex: number;
  paddingTop: number;
  paddingBottom: number;
  /** Returns a stable ref callback for `rowIndex` (zero observer churn on scroll re-renders). */
  getRowRef: (rowIndex: number) => (el: HTMLElement | null) => void;
  /** Direct measurement helper for callers that manage their own stable ref callback. */
  measureRow: (rowIndex: number, el: HTMLElement | null) => void;
}

/**
 * Lightweight, zero-dependency variable-height row virtualizer using spacer padding
 * and a single shared ResizeObserver so semantic DOM structure, CSS grid/divide classes,
 * and keyboard scrolling remain intact with zero layout thrash during scroll.
 */
export function useVirtualList({
  rowCount,
  estimateRowHeight,
  gap = 0,
  overscan = 4,
  threshold = 24,
  scrollElementRef,
  listOffsetRef,
  resetKey,
}: UseVirtualListOptions): VirtualRangeResult {
  const active = rowCount > threshold;
  const measuredHeightsRef = useRef<Map<number, number>>(new Map());
  const rowToElementRef = useRef<Map<number, HTMLElement>>(new Map());
  const elementToRowRef = useRef<WeakMap<Element, number>>(new WeakMap());
  const rowRefCallbacksRef = useRef<Map<number, (el: HTMLElement | null) => void>>(new Map());
  const sharedObserverRef = useRef<ResizeObserver | null>(null);
  const measureRafRef = useRef<number>(0);
  const [measureVersion, setMeasureVersion] = useState(0);
  const [viewport, setViewport] = useState<{ scrollTop: number; height: number; listTop: number }>({
    scrollTop: 0,
    height: 600,
    listTop: 0,
  });

  const scheduleMeasureCommit = useCallback(() => {
    if (measureRafRef.current !== 0) return;
    measureRafRef.current = window.requestAnimationFrame(() => {
      measureRafRef.current = 0;
      setMeasureVersion((v) => v + 1);
    });
  }, []);

  const ensureSharedObserver = useCallback((): ResizeObserver | null => {
    if (sharedObserverRef.current) return sharedObserverRef.current;
    if (typeof ResizeObserver === "undefined") return null;
    sharedObserverRef.current = new ResizeObserver((entries) => {
      let changed = false;
      for (const entry of entries) {
        const rowIndex = elementToRowRef.current.get(entry.target);
        if (rowIndex === undefined) continue;
        const borderBox = entry.borderBoxSize?.[0];
        const rawHeight = borderBox ? borderBox.blockSize : entry.contentRect.height;
        const h = Math.round(rawHeight);
        if (h <= 0) continue;
        const prev = measuredHeightsRef.current.get(rowIndex);
        if (prev === undefined || Math.abs(prev - h) >= 2) {
          measuredHeightsRef.current.set(rowIndex, h);
          changed = true;
        }
      }
      if (changed) {
        scheduleMeasureCommit();
      }
    });
    return sharedObserverRef.current;
  }, [scheduleMeasureCommit]);

  // Clear cached measurements when resetKey changes (e.g., grid columns or tab switched)
  useEffect(() => {
    measuredHeightsRef.current.clear();
    if (resetKey !== undefined) {
      scheduleMeasureCommit();
    }
  }, [resetKey, scheduleMeasureCommit]);

  // Drop stale measured entries & cached ref callbacks when rowCount shrinks
  useEffect(() => {
    const heights = measuredHeightsRef.current;
    for (const key of heights.keys()) {
      if (key >= rowCount) {
        heights.delete(key);
      }
    }
    const callbacks = rowRefCallbacksRef.current;
    if (callbacks.size > rowCount + 64) {
      for (const key of callbacks.keys()) {
        if (key >= rowCount) {
          callbacks.delete(key);
        }
      }
    }
  }, [rowCount]);

  // Disconnect shared ResizeObserver & pending rAF on unmount
  useEffect(() => {
    const rowToElement = rowToElementRef.current;
    return () => {
      sharedObserverRef.current?.disconnect();
      sharedObserverRef.current = null;
      rowToElement.clear();
      if (measureRafRef.current !== 0) {
        window.cancelAnimationFrame(measureRafRef.current);
        measureRafRef.current = 0;
      }
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    const scrollEl = scrollElementRef.current;
    if (!scrollEl) return;

    let rafId = 0;

    const readViewport = () => {
      rafId = 0;
      const scrollTop = scrollEl.scrollTop;
      const height = scrollEl.clientHeight || 600;
      let listTop = 0;
      const listEl = listOffsetRef?.current;
      if (listEl && listEl !== scrollEl) {
        const scrollRect = scrollEl.getBoundingClientRect();
        const listRect = listEl.getBoundingClientRect();
        listTop = Math.max(0, listRect.top - scrollRect.top + scrollTop);
      }
      setViewport((prev) =>
        Math.abs(prev.scrollTop - scrollTop) < 1 &&
        Math.abs(prev.height - height) < 1 &&
        Math.abs(prev.listTop - listTop) < 1
          ? prev
          : { scrollTop, height, listTop },
      );
    };

    const scheduleRead = () => {
      if (rafId === 0) {
        rafId = window.requestAnimationFrame(readViewport);
      }
    };

    readViewport();
    scrollEl.addEventListener("scroll", scheduleRead, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(scheduleRead);
      resizeObserver.observe(scrollEl);
    }

    return () => {
      scrollEl.removeEventListener("scroll", scheduleRead);
      resizeObserver?.disconnect();
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [active, listOffsetRef, scrollElementRef]);

  const measureRow = useCallback(
    (rowIndex: number, el: HTMLElement | null) => {
      const rowToElement = rowToElementRef.current;
      const prevEl = rowToElement.get(rowIndex);

      if (prevEl === el) {
        return;
      }

      const observer = sharedObserverRef.current;
      if (prevEl) {
        observer?.unobserve(prevEl);
        rowToElement.delete(rowIndex);
      }

      if (!el) return;

      rowToElement.set(rowIndex, el);
      elementToRowRef.current.set(el, rowIndex);

      const h = Math.round(el.getBoundingClientRect().height);
      if (h > 0) {
        const prevH = measuredHeightsRef.current.get(rowIndex);
        if (prevH === undefined || Math.abs(prevH - h) >= 2) {
          measuredHeightsRef.current.set(rowIndex, h);
          scheduleMeasureCommit();
        }
      }

      ensureSharedObserver()?.observe(el);
    },
    [ensureSharedObserver, scheduleMeasureCommit],
  );

  const getRowRef = useCallback(
    (rowIndex: number): ((el: HTMLElement | null) => void) => {
      const callbacks = rowRefCallbacksRef.current;
      let cb = callbacks.get(rowIndex);
      if (!cb) {
        cb = (el: HTMLElement | null) => {
          measureRow(rowIndex, el);
        };
        callbacks.set(rowIndex, cb);
      }
      return cb;
    },
    [measureRow],
  );

  return useMemo<VirtualRangeResult>(() => {
    void measureVersion;
    if (!active || rowCount === 0) {
      return {
        virtualized: false,
        startIndex: 0,
        endIndex: Math.max(0, rowCount - 1),
        paddingTop: 0,
        paddingBottom: 0,
        getRowRef,
        measureRow,
      };
    }

    const heights = measuredHeightsRef.current;
    const relScrollTop = Math.max(0, viewport.scrollTop - viewport.listTop);
    const relScrollBottom = relScrollTop + viewport.height;

    // Build prefix offsets in O(rowCount) (fast numeric loop; <0.1 ms even for 10,000 rows)
    let cursor = 0;
    let firstVisible = 0;
    let foundFirst = false;
    let lastVisible = rowCount - 1;
    let foundLast = false;

    const rowTops = new Float64Array(rowCount);
    const rowBottoms = new Float64Array(rowCount);

    for (let i = 0; i < rowCount; i += 1) {
      const h = heights.get(i) ?? estimateRowHeight;
      rowTops[i] = cursor;
      const bottom = cursor + h;
      rowBottoms[i] = bottom;
      if (!foundFirst && bottom >= relScrollTop) {
        firstVisible = i;
        foundFirst = true;
      }
      if (foundFirst && !foundLast && cursor > relScrollBottom) {
        lastVisible = Math.max(firstVisible, i - 1);
        foundLast = true;
      }
      cursor = bottom + (i < rowCount - 1 ? gap : 0);
    }

    const totalHeight = cursor;
    const startIndex = Math.max(0, firstVisible - overscan);
    const endIndex = Math.min(rowCount - 1, (foundLast ? lastVisible : rowCount - 1) + overscan);

    const paddingTop = Math.max(0, Math.round(rowTops[startIndex] ?? 0));
    const renderedBottom = rowBottoms[endIndex] ?? totalHeight;
    const paddingBottom = Math.max(0, Math.round(totalHeight - renderedBottom));

    return {
      virtualized: true,
      startIndex,
      endIndex,
      paddingTop,
      paddingBottom,
      getRowRef,
      measureRow,
    };
  }, [active, estimateRowHeight, gap, getRowRef, measureRow, measureVersion, overscan, rowCount, viewport]);
}
