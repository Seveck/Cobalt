import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";

/**
 * A full-width shell row whose content may appear and disappear (indexing, live AI activity).
 * Its height follows the content with an eased transition, so the view below slides instead of
 * jumping when the row pops in or out. `layer` keeps the row's own stacking level (its dropdowns
 * open over the view below).
 */
export function EasedRow({ layer, children }: { layer: string; children: ReactNode }) {
  const innerRef = useRef<HTMLDivElement | null>(null);
  const heightRef = useRef(0);
  const [height, setHeight] = useState(0);
  // Clip only while the height moves: the rows open dropdowns below themselves.
  const [moving, setMoving] = useState(false);
  const reducedMotion = usePrefersReducedMotion();

  useLayoutEffect(() => {
    const inner = innerRef.current;
    if (!inner) return;
    const measure = () => {
      const next = inner.getBoundingClientRect().height;
      if (next === heightRef.current) return;
      heightRef.current = next;
      setHeight(next);
      if (!reducedMotion) setMoving(true);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [reducedMotion]);

  return (
    <div
      style={{ height }}
      onTransitionEnd={(e) => {
        if (e.target === e.currentTarget) setMoving(false);
      }}
      className={`relative shrink-0 ${layer} ${
        reducedMotion ? "" : "transition-[height] duration-300 ease-out"
      } ${moving ? "overflow-hidden" : "overflow-visible"}`}
    >
      <div ref={innerRef}>{children}</div>
    </div>
  );
}
