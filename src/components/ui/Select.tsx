import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  detail?: string;
  disabled?: boolean;
}

export interface SelectProps<T extends string = string> {
  value: T;
  options: readonly SelectOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  id?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  size?: "sm" | "md";
  placement?: "auto" | "top" | "bottom";
  align?: "left" | "right";
  className?: string;
  menuClassName?: string;
}

interface SelectCoords {
  placement: "top" | "bottom";
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  minWidth: number;
  maxWidth: number;
  maxHeight: number;
}

const POPOVER_GAP = 4;
const VIEWPORT_MARGIN = 8;
const MAX_MENU_HEIGHT = 240;
const MIN_FLIP_SPACE = 220;

function findNextEnabledIndex<T extends string>(
  options: readonly SelectOption<T>[],
  start: number,
  step: 1 | -1,
): number {
  const len = options.length;
  if (len === 0) return -1;
  for (let i = 0; i < len; i += 1) {
    const idx = (start + step * i + len) % len;
    if (!options[idx]?.disabled) return idx;
  }
  return -1;
}

/**
 * Custom dark-themed accessible dropdown (`role="combobox"` + `role="listbox"`).
 * Renders its listbox in a `document.body` portal so it never clips behind sibling
 * stacking contexts, animated containers, overflow panes, or modal dialogs.
 */
export function Select<T extends string = string>({
  value,
  options,
  onChange,
  disabled = false,
  id,
  ariaLabel,
  ariaLabelledBy,
  size = "md",
  placement = "auto",
  align = "left",
  className = "",
  menuClassName = "",
}: SelectProps<T>) {
  const baseId = useId();
  const listboxId = `${baseId}-listbox`;
  const triggerId = id ?? `${baseId}-trigger`;

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listboxRef = useRef<HTMLUListElement>(null);
  const typeaheadRef = useRef<{ buffer: string; timer: number | null }>({
    buffer: "",
    timer: null,
  });

  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<SelectCoords | null>(null);
  const [highlightedIndex, setHighlightedIndex] = useState<number>(-1);

  const selectedIndex = options.findIndex((opt) => opt.value === value);
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  const updatePosition = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect || typeof window === "undefined") return;

    if (
      rect.bottom < 0 ||
      rect.top > window.innerHeight ||
      rect.right < 0 ||
      rect.left > window.innerWidth
    ) {
      closeMenu(false);
      return;
    }

    const spaceBelow = window.innerHeight - rect.bottom - POPOVER_GAP - VIEWPORT_MARGIN;
    const spaceAbove = rect.top - POPOVER_GAP - VIEWPORT_MARGIN;

    const resolvedPlacement: "top" | "bottom" =
      placement === "top" || placement === "bottom"
        ? placement
        : spaceBelow < MIN_FLIP_SPACE && spaceAbove > spaceBelow
          ? "top"
          : "bottom";

    const availableHeight = Math.max(
      120,
      Math.floor(resolvedPlacement === "top" ? spaceAbove : spaceBelow),
    );
    const maxHeight = Math.min(MAX_MENU_HEIGHT, availableHeight);
    const minWidth = Math.min(rect.width, Math.max(0, window.innerWidth - VIEWPORT_MARGIN * 2));

    const verticalPos =
      resolvedPlacement === "top"
        ? { bottom: Math.max(VIEWPORT_MARGIN, window.innerHeight - rect.top + POPOVER_GAP) }
        : { top: Math.max(VIEWPORT_MARGIN, rect.bottom + POPOVER_GAP) };

    if (align === "right") {
      const right = Math.max(VIEWPORT_MARGIN, window.innerWidth - rect.right);
      const maxWidth = Math.max(minWidth, window.innerWidth - right - VIEWPORT_MARGIN);
      setCoords({
        placement: resolvedPlacement,
        ...verticalPos,
        right,
        minWidth,
        maxWidth,
        maxHeight,
      });
    } else {
      const left = Math.max(
        VIEWPORT_MARGIN,
        Math.min(
          rect.left,
          Math.max(VIEWPORT_MARGIN, window.innerWidth - minWidth - VIEWPORT_MARGIN),
        ),
      );
      const maxWidth = Math.max(minWidth, window.innerWidth - left - VIEWPORT_MARGIN);
      setCoords({
        placement: resolvedPlacement,
        ...verticalPos,
        left,
        minWidth,
        maxWidth,
        maxHeight,
      });
    }
  }, [align, closeMenu, placement]);

  const openMenu = useCallback(
    (initialIndex?: number) => {
      if (disabled || options.length === 0) return;
      const start =
        initialIndex !== undefined
          ? initialIndex
          : selectedIndex >= 0 && !options[selectedIndex]?.disabled
            ? selectedIndex
            : findNextEnabledIndex(options, 0, 1);
      setHighlightedIndex(start);
      setOpen(true);
    },
    [disabled, options, selectedIndex],
  );

  const commitIndex = useCallback(
    (index: number) => {
      const opt = options[index];
      if (!opt || opt.disabled) return;
      if (opt.value !== value) {
        onChange(opt.value);
      }
      closeMenu(true);
    },
    [closeMenu, onChange, options, value],
  );

  useLayoutEffect(() => {
    if (!open) {
      setCoords(null);
      return;
    }
    updatePosition();
    const handleScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && listboxRef.current?.contains(target)) {
        return;
      }
      updatePosition();
    };
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", handleScroll, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        (containerRef.current?.contains(target) || listboxRef.current?.contains(target))
      ) {
        return;
      }
      closeMenu(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true);
      }
    };
    const handleWindowBlur = () => closeMenu(false);

    document.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("blur", handleWindowBlur);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [closeMenu, open]);

  useEffect(() => {
    if (!open || !coords || highlightedIndex < 0) return;
    const optionEl = listboxRef.current?.querySelector<HTMLElement>(
      `[data-option-index="${highlightedIndex}"]`,
    );
    optionEl?.scrollIntoView({ block: "nearest" });
  }, [coords, highlightedIndex, open]);

  useEffect(() => {
    const state = typeaheadRef.current;
    return () => {
      if (state.timer !== null) {
        window.clearTimeout(state.timer);
      }
    };
  }, []);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;

    switch (event.key) {
      case "ArrowDown": {
        event.preventDefault();
        if (!open) {
          openMenu();
        } else {
          setHighlightedIndex((prev) =>
            findNextEnabledIndex(options, prev < 0 ? 0 : prev + 1, 1),
          );
        }
        return;
      }
      case "ArrowUp": {
        event.preventDefault();
        if (!open) {
          openMenu();
        } else {
          setHighlightedIndex((prev) =>
            findNextEnabledIndex(options, prev < 0 ? options.length - 1 : prev - 1, -1),
          );
        }
        return;
      }
      case "Home": {
        if (!open) return;
        event.preventDefault();
        setHighlightedIndex(findNextEnabledIndex(options, 0, 1));
        return;
      }
      case "End": {
        if (!open) return;
        event.preventDefault();
        setHighlightedIndex(findNextEnabledIndex(options, options.length - 1, -1));
        return;
      }
      case "Enter":
      case " ": {
        event.preventDefault();
        if (!open) {
          openMenu();
        } else if (highlightedIndex >= 0) {
          commitIndex(highlightedIndex);
        } else {
          closeMenu(true);
        }
        return;
      }
      case "Escape": {
        if (!open) return;
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true);
        return;
      }
      case "Tab": {
        if (open) {
          closeMenu(false);
        }
        return;
      }
      default: {
        if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
          const state = typeaheadRef.current;
          if (state.timer !== null) {
            window.clearTimeout(state.timer);
          }
          state.buffer = (state.buffer + event.key).toLowerCase();
          state.timer = window.setTimeout(() => {
            state.buffer = "";
            state.timer = null;
          }, 500);

          const matchIdx = options.findIndex(
            (opt) => !opt.disabled && opt.label.toLowerCase().startsWith(state.buffer),
          );
          if (matchIdx >= 0) {
            if (open) {
              setHighlightedIndex(matchIdx);
            } else {
              const matched = options[matchIdx];
              if (matched && matched.value !== value) {
                onChange(matched.value);
              }
            }
          }
        }
      }
    }
  };

  const sizeClasses =
    size === "sm"
      ? "h-7 px-2.5 text-xs gap-2"
      : "h-10 px-3 text-sm gap-2.5";

  const activeDescendantId =
    open && highlightedIndex >= 0 ? `${listboxId}-opt-${highlightedIndex}` : undefined;

  const menuStyle: CSSProperties | undefined = coords
    ? {
        position: "fixed",
        top: coords.top,
        bottom: coords.bottom,
        left: coords.left,
        right: coords.right,
        minWidth: coords.minWidth,
        maxWidth: coords.maxWidth,
        maxHeight: coords.maxHeight,
        boxShadow: "var(--cobalt-shadow-elevated)",
      }
    : undefined;

  const listboxPortal =
    open && coords && typeof document !== "undefined"
      ? createPortal(
          <ul
            ref={listboxRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
            style={menuStyle}
            onClick={(event) => event.stopPropagation()}
            className={`z-[80] overflow-y-auto rounded-[2px] border border-rule-strong bg-surface py-1 ${
              coords.placement === "top" ? "cobalt-panel-enter-up" : "cobalt-panel-enter-down"
            } ${menuClassName}`}
          >
            {options.map((opt, index) => {
              const isSelected = opt.value === value;
              const isHighlighted = index === highlightedIndex;
              return (
                <li
                  key={opt.value}
                  id={`${listboxId}-opt-${index}`}
                  role="option"
                  data-option-index={index}
                  aria-selected={isSelected}
                  aria-disabled={opt.disabled || undefined}
                  onMouseEnter={() => {
                    if (!opt.disabled) setHighlightedIndex(index);
                  }}
                  onMouseDown={(event) => {
                    // Prevent trigger blur before selection commits.
                    event.preventDefault();
                  }}
                  onClick={() => commitIndex(index)}
                  className={`flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-xs transition-colors select-none ${
                    opt.disabled
                      ? "cursor-not-allowed text-bone-subtle opacity-50"
                      : isSelected && isHighlighted
                        ? "bg-cobalt-wash text-bone"
                        : isHighlighted
                          ? "bg-surface-3 text-bone"
                          : isSelected
                            ? "bg-cobalt-wash/70 text-bone"
                            : "bg-surface text-bone-muted"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium">{opt.label}</div>
                    {opt.detail && (
                      <div className="truncate font-mono text-[10px] text-bone-subtle">
                        {opt.detail}
                      </div>
                    )}
                  </div>
                  {isSelected && (
                    <Check size={13} className="shrink-0 text-cobalt-ink" aria-hidden />
                  )}
                </li>
              );
            })}
          </ul>,
          document.body,
        )
      : null;

  return (
    <div ref={containerRef} className={`relative inline-block ${className}`}>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        role="combobox"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-activedescendant={activeDescendantId}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        onClick={() => (open ? closeMenu(false) : openMenu())}
        onKeyDown={handleKeyDown}
        className={`flex w-full items-center justify-between rounded-[2px] border border-rule-strong bg-surface-2 text-left font-medium text-bone transition-colors hover:border-cobalt-ink/60 hover:bg-surface-3 focus-visible:border-cobalt-ink focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-45 ${sizeClasses}`}
      >
        <span className="truncate">{selectedOption?.label ?? value}</span>
        <ChevronDown
          size={size === "sm" ? 13 : 15}
          aria-hidden
          className={`shrink-0 text-bone-muted transition-transform duration-150 ${
            open ? "rotate-180 text-cobalt-ink" : ""
          }`}
        />
      </button>

      {listboxPortal}
    </div>
  );
}
