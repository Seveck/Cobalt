import { useEffect, useId, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";

function readFlag(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

interface FoldSectionProps {
  title: string;
  /** Remembers open/closed across sessions under this localStorage key. */
  storageKey: string;
  children: ReactNode;
}

/**
 * A folded group of secondary details with an eased height transition. Content stays mounted
 * (`inert` while folded) so its data and dialogs keep their state; it clips only while folded
 * or moving, so dropdowns inside are not cut off.
 */
export function FoldSection({ title, storageKey, children }: FoldSectionProps) {
  const contentId = useId();
  const reducedMotion = usePrefersReducedMotion();
  const [open, setOpen] = useState(() => readFlag(storageKey));
  const [moving, setMoving] = useState(false);

  useEffect(() => {
    try {
      window.localStorage.setItem(storageKey, open ? "1" : "0");
    } catch {
      // Storage unavailable: the choice lasts for this session only.
    }
  }, [open, storageKey]);

  return (
    <div className="border-t border-rule pt-3">
      <button
        type="button"
        onClick={() => {
          if (!reducedMotion) setMoving(true);
          setOpen((v) => !v);
        }}
        aria-expanded={open}
        aria-controls={contentId}
        className="flex w-full items-center justify-between gap-2 rounded-[2px] py-1 text-left font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-bone-subtle transition-colors hover:text-bone"
      >
        <span>{title}</span>
        <ChevronDown
          size={13}
          className={`shrink-0 transition-transform duration-300 ease-out ${open ? "rotate-180" : ""}`}
          aria-hidden
        />
      </button>
      <div
        id={contentId}
        style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
        onTransitionEnd={(e) => {
          if (e.target === e.currentTarget) setMoving(false);
        }}
        className={`grid ${reducedMotion ? "" : "transition-[grid-template-rows] duration-300 ease-out"}`}
      >
        <div inert={!open} className={`min-h-0 ${!open || moving ? "overflow-hidden" : ""}`}>
          <div className="space-y-5 pt-3">{children}</div>
        </div>
      </div>
    </div>
  );
}
