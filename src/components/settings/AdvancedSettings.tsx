import { useEffect, useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";

const STORAGE_KEY = "cobalt.settingsAdvancedOpen";

function readOpen(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * The advanced part of Settings (engine, OCR, savings estimate, hardware, uninstall), folded
 * by default so the page starts with what most people change. The sections stay mounted while
 * folded (`inert`), so their deep-link focus keeps working; `forceOpen` unfolds instantly for
 * such a link, without animation, so the scroll lands on the right place.
 */
export function AdvancedSettings({
  forceOpen,
  children,
}: {
  forceOpen: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const contentId = useId();
  const reducedMotion = usePrefersReducedMotion();
  const [userOpen, setUserOpen] = useState(readOpen);
  // Clip only while folded or moving: open sections show dropdowns that may overflow.
  const [moving, setMoving] = useState(false);

  const open = userOpen || forceOpen;
  const animated = !reducedMotion && !forceOpen;

  useEffect(() => {
    if (forceOpen) setUserOpen(true);
  }, [forceOpen]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, userOpen ? "1" : "0");
    } catch {
      // Storage unavailable: the choice lasts for this session only.
    }
  }, [userOpen]);

  const toggle = () => {
    if (animated) setMoving(true);
    setUserOpen((v) => !v);
  };

  return (
    <div>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-controls={contentId}
        className="flex w-full items-center justify-between gap-4 rounded-[2px] border border-rule bg-surface px-5 py-4 text-left transition-colors hover:bg-surface-2"
      >
        <span className="flex min-w-0 items-start gap-3">
          <SlidersHorizontal size={16} className="mt-0.5 shrink-0 text-bone-muted" aria-hidden />
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-bone">
              {t("settings.advanced.title")}
            </span>
            <span className="mt-0.5 block text-xs text-bone-muted">
              {t("settings.advanced.description")}
            </span>
          </span>
        </span>
        <ChevronDown
          size={16}
          className={`shrink-0 text-bone-muted transition-transform duration-300 ease-out ${
            open ? "rotate-180" : ""
          }`}
          aria-hidden
        />
      </button>

      <div
        id={contentId}
        style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
        onTransitionEnd={(e) => {
          if (e.target === e.currentTarget) setMoving(false);
        }}
        className={`grid ${animated ? "transition-[grid-template-rows] duration-300 ease-out" : ""}`}
      >
        <div
          inert={!open}
          className={`min-h-0 ${!open || moving ? "overflow-hidden" : ""}`}
        >
          <div className="space-y-6 pt-6">{children}</div>
        </div>
      </div>
    </div>
  );
}
