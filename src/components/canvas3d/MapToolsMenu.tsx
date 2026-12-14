import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Clock, GitBranch, MoreHorizontal, SearchCode } from "lucide-react";
import { GemIcon } from "@/components/icons/GemIcon";

export type MapTool = "rag" | "timeTravel" | "clean" | "branches";

interface MapToolsMenuProps {
  /** Tools whose panel is open right now (shown as active). */
  active: ReadonlySet<MapTool>;
  onSelect: (tool: MapTool) => void;
}

const ITEMS: { tool: MapTool; icon: ReactNode }[] = [
  { tool: "clean", icon: <GemIcon size={13} aria-hidden /> },
  { tool: "timeTravel", icon: <Clock size={13} aria-hidden /> },
  { tool: "rag", icon: <SearchCode size={13} aria-hidden /> },
  { tool: "branches", icon: <GitBranch size={13} aria-hidden /> },
];

/**
 * The map's occasional tools behind one button, each with a plain description, so the
 * toolbar keeps only what is used every day.
 */
export function MapToolsMenu({ active, onSelect }: MapToolsMenuProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const anyActive = active.size > 0;

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`inline-flex items-center gap-1.5 rounded-[2px] border px-2 py-1 font-mono text-[11px] transition-colors ${
          open || anyActive
            ? "border-cobalt-rule bg-cobalt-wash font-semibold text-cobalt-ink"
            : "border-rule-strong bg-surface/95 text-bone-muted hover:bg-surface-2 hover:text-bone"
        }`}
      >
        <MoreHorizontal size={12} aria-hidden />
        <span>{t("mapTools.button")}</span>
      </button>

      <div
        role="menu"
        aria-hidden={!open}
        className={`absolute right-0 top-full z-40 mt-1.5 w-72 origin-top-right rounded-[3px] border border-rule-strong bg-surface p-1 shadow-xl transition-[opacity,transform] duration-200 ease-out ${
          open ? "pointer-events-auto scale-100 opacity-100" : "pointer-events-none scale-95 opacity-0"
        }`}
      >
        {ITEMS.map(({ tool, icon }) => {
          const isActive = active.has(tool);
          return (
            <button
              key={tool}
              type="button"
              role="menuitemcheckbox"
              aria-checked={isActive}
              tabIndex={open ? 0 : -1}
              onClick={() => {
                setOpen(false);
                onSelect(tool);
              }}
              className={`flex w-full items-start gap-2.5 rounded-[2px] px-2.5 py-2 text-left transition-colors ${
                isActive ? "bg-cobalt-wash" : "hover:bg-surface-2"
              }`}
            >
              <span className={`mt-0.5 shrink-0 ${isActive ? "text-cobalt-ink" : "text-bone-muted"}`}>
                {icon}
              </span>
              <span className="min-w-0">
                <span
                  className={`block text-[12px] font-medium ${isActive ? "text-cobalt-ink" : "text-bone"}`}
                >
                  {t(`mapTools.${tool}.label`)}
                </span>
                <span className="block text-[11px] leading-snug text-bone-subtle">
                  {t(`mapTools.${tool}.description`)}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
