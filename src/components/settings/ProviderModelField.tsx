import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import {
  Check,
  ChevronDown,
  List,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { GemIcon } from "@/components/icons/GemIcon";
import { ErrorAlert } from "@/components/ui";
import {
  isNonChatModel,
  isRecommendedModel,
  sortProviderModels,
} from "@/lib/assistant";
import type { DisplayError } from "@/lib/friendlyError";
import type { AssistantProviderKind } from "@/types/contracts";

export interface ProviderModelFieldProps {
  id: string;
  value: string;
  onChange: (model: string) => void;
  providerKind?: AssistantProviderKind;
  models: readonly string[];
  /** Shown (marked as suggestions) while the provider's own list is not loaded. */
  suggestions?: readonly string[];
  loading: boolean;
  hasLoadedOnce: boolean;
  error: DisplayError | null;
  onDismissError?: () => void;
  canFetch: boolean;
  needsKeyToFetch: boolean;
  onFetchModels?: () => void;
  placeholder: string;
  disabled?: boolean;
  /** Increment to exit manual free-text mode (e.g. after switching provider or saving a new key). */
  resetModeNonce?: number;
}

interface PopoverCoords {
  placement: "top" | "bottom";
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxHeight: number;
}

const POPOVER_GAP = 4;
const VIEWPORT_MARGIN = 8;
const MAX_POPOVER_HEIGHT = 340;
const MIN_FLIP_SPACE = 260;

export function ProviderModelField({
  id,
  value,
  onChange,
  providerKind,
  models: loadedModels,
  suggestions = [],
  loading,
  hasLoadedOnce,
  error,
  onDismissError,
  canFetch,
  needsKeyToFetch,
  onFetchModels,
  placeholder,
  disabled = false,
  resetModeNonce = 0,
}: ProviderModelFieldProps) {
  const { t } = useTranslation();
  const baseId = useId();
  const labelId = `${baseId}-label`;
  const listboxId = `${baseId}-listbox`;

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const customInputRef = useRef<HTMLInputElement>(null);
  const listboxRef = useRef<HTMLUListElement>(null);
  const hasFocusedSearchRef = useRef(false);

  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);
  const [search, setSearch] = useState("");
  const [showAllModels, setShowAllModels] = useState(false);
  const [customMode, setCustomMode] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState<number>(-1);

  useEffect(() => {
    setCustomMode(false);
    setOpen(false);
    setSearch("");
    setShowAllModels(false);
  }, [resetModeNonce]);

  const suggestedOnly = loadedModels.length === 0 && suggestions.length > 0;
  const models = suggestedOnly ? suggestions : loadedModels;
  const useDropdown = !customMode && (models.length > 0 || loading);

  const sortedAllModels = useMemo(
    () => sortProviderModels(models, providerKind),
    [models, providerKind],
  );

  const chatModels = useMemo(
    () => sortedAllModels.filter((m) => !isNonChatModel(m)),
    [sortedAllModels],
  );

  const hiddenNonChatCount = sortedAllModels.length - chatModels.length;

  const visiblePool = showAllModels ? sortedAllModels : chatModels;

  const filteredModels = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return visiblePool;
    return visiblePool.filter((m) => m.toLowerCase().includes(q));
  }, [search, visiblePool]);

  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false);
    setSearch("");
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
    const placement: "top" | "bottom" =
      spaceBelow < MIN_FLIP_SPACE && spaceAbove > spaceBelow ? "top" : "bottom";

    const availableHeight = Math.max(
      160,
      Math.floor(placement === "top" ? spaceAbove : spaceBelow),
    );
    const maxHeight = Math.min(MAX_POPOVER_HEIGHT, availableHeight);
    const width = Math.min(rect.width, Math.max(0, window.innerWidth - VIEWPORT_MARGIN * 2));
    const left = Math.max(
      VIEWPORT_MARGIN,
      Math.min(
        rect.left,
        Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN),
      ),
    );

    setCoords({
      placement,
      ...(placement === "top"
        ? { bottom: Math.max(VIEWPORT_MARGIN, window.innerHeight - rect.top + POPOVER_GAP) }
        : { top: Math.max(VIEWPORT_MARGIN, rect.bottom + POPOVER_GAP) }),
      left,
      width,
      maxHeight,
    });
  }, [closeMenu]);

  const openMenu = useCallback(() => {
    if (disabled) return;
    const idx = visiblePool.indexOf(value);
    setHighlightedIndex(idx >= 0 ? idx : visiblePool.length > 0 ? 0 : -1);
    setOpen(true);
  }, [disabled, value, visiblePool]);

  const switchToCustomMode = useCallback(
    (prefill?: string) => {
      setOpen(false);
      setSearch("");
      setCustomMode(true);
      if (prefill !== undefined && prefill.trim()) {
        onChange(prefill.trim());
      }
      window.requestAnimationFrame(() => {
        customInputRef.current?.focus();
      });
    },
    [onChange],
  );

  const commitModel = useCallback(
    (model: string) => {
      onChange(model);
      closeMenu(true);
    },
    [closeMenu, onChange],
  );

  // Compute portal coordinates synchronously before paint and track resize / ancestor scroll
  useLayoutEffect(() => {
    if (!open) {
      setCoords(null);
      hasFocusedSearchRef.current = false;
      return;
    }
    updatePosition();
    const handleScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && popoverRef.current?.contains(target)) {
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

  // Focus search input once the portal mounts
  useEffect(() => {
    if (!open || !coords || hasFocusedSearchRef.current) return;
    hasFocusedSearchRef.current = true;
    const frame = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [coords, open]);

  // Keep highlight valid when search query or filter toggle changes the list
  useEffect(() => {
    if (!open) return;
    if (filteredModels.length === 0) {
      setHighlightedIndex(-1);
    } else {
      const selectedIdx = filteredModels.indexOf(value);
      setHighlightedIndex(selectedIdx >= 0 ? selectedIdx : 0);
    }
  }, [filteredModels, open, value]);

  // Close on outside click / Escape / window blur
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        (containerRef.current?.contains(target) || popoverRef.current?.contains(target))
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

  // Keep highlighted option visible in scroll container
  useEffect(() => {
    if (!open || !coords || highlightedIndex < 0) return;
    const optionEl = listboxRef.current?.querySelector<HTMLElement>(
      `[data-option-index="${highlightedIndex}"]`,
    );
    optionEl?.scrollIntoView({ block: "nearest" });
  }, [coords, highlightedIndex, open]);

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (
      event.key === "ArrowDown" ||
      event.key === "ArrowUp" ||
      event.key === "Enter" ||
      event.key === " "
    ) {
      event.preventDefault();
      if (!open) openMenu();
    }
  };

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (filteredModels.length > 0) {
        setHighlightedIndex((prev) => (prev + 1) % filteredModels.length);
      }
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (filteredModels.length > 0) {
        setHighlightedIndex((prev) =>
          prev <= 0 ? filteredModels.length - 1 : prev - 1,
        );
      }
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (highlightedIndex >= 0 && filteredModels[highlightedIndex]) {
        commitModel(filteredModels[highlightedIndex]);
      } else if (search.trim()) {
        switchToCustomMode(search.trim());
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
    }
  };

  const activeDescendantId =
    open && highlightedIndex >= 0 ? `${listboxId}-opt-${highlightedIndex}` : undefined;

  const selectedIsRecommended = Boolean(value.trim()) && isRecommendedModel(value, providerKind);

  const popoverStyle: CSSProperties | undefined = coords
    ? {
        position: "fixed",
        top: coords.top,
        bottom: coords.bottom,
        left: coords.left,
        width: coords.width,
        maxHeight: coords.maxHeight,
        boxShadow: "var(--cobalt-shadow-elevated)",
      }
    : undefined;

  const popoverPortal =
    open && coords && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={popoverRef}
            style={popoverStyle}
            onClick={(event) => event.stopPropagation()}
            className={`z-[80] flex flex-col overflow-hidden rounded-[2px] border border-rule-strong bg-surface ${
              coords.placement === "top" ? "cobalt-panel-enter-up" : "cobalt-panel-enter-down"
            }`}
          >
            {/* Sticky search bar + non-chat filter toggle */}
            <div className="shrink-0 border-b border-rule p-1.5">
              <div className="relative">
                <Search
                  size={12}
                  aria-hidden
                  className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-bone-subtle"
                />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={handleSearchKeyDown}
                  placeholder={t("assistant.settings.form.modelSearchPlaceholder")}
                  aria-label={t("assistant.settings.form.modelSearchPlaceholder")}
                  className="h-7 w-full rounded-[2px] border border-rule bg-void pr-6 pl-7 font-mono text-xs text-bone placeholder:text-bone-subtle focus:border-cobalt-ink focus:outline-none"
                />
                {search && (
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setSearch("");
                      searchInputRef.current?.focus();
                    }}
                    aria-label={t("common.close")}
                    className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded-[2px] p-0.5 text-bone-subtle hover:text-bone"
                  >
                    <X size={11} aria-hidden />
                  </button>
                )}
              </div>

              {hiddenNonChatCount > 0 && (
                <div className="mt-1.5 flex items-center justify-between gap-2 px-0.5">
                  <span className="truncate font-mono text-[10px] text-bone-subtle">
                    {showAllModels
                      ? t("assistant.settings.form.modelAllShownCount", {
                          count: sortedAllModels.length,
                        })
                      : t("assistant.settings.form.modelHiddenCount", {
                          count: hiddenNonChatCount,
                        })}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={showAllModels}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setShowAllModels((prev) => !prev)}
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] font-medium transition-colors ${
                      showAllModels
                        ? "border-cobalt-rule bg-cobalt-wash text-cobalt-ink"
                        : "border-rule bg-void text-bone-muted hover:border-rule-strong hover:text-bone"
                    }`}
                  >
                    <span
                      className={`inline-block h-1.5 w-1.5 rounded-full ${
                        showAllModels ? "bg-cobalt-ink" : "bg-bone-subtle"
                      }`}
                      aria-hidden
                    />
                    <span>{t("assistant.settings.form.modelShowAllToggle")}</span>
                  </button>
                </div>
              )}
            </div>

            {/* Scrollable options list */}
            <ul
              ref={listboxRef}
              id={listboxId}
              role="listbox"
              aria-labelledby={labelId}
              className="min-h-0 flex-1 overflow-y-auto py-1"
            >
              {loading && models.length === 0 ? (
                <li className="flex items-center gap-2 px-3 py-2.5 font-mono text-[11px] text-bone-muted">
                  <Loader2 size={12} className="animate-spin text-cobalt-ink" aria-hidden />
                  <span>{t("assistant.settings.form.modelLoading")}</span>
                </li>
              ) : filteredModels.length === 0 ? (
                <li className="space-y-2 px-3 py-2 text-[11px] text-bone-muted">
                  <p>
                    {search.trim()
                      ? t("assistant.settings.form.modelNoMatches", {
                          query: search.trim(),
                        })
                      : t("assistant.settings.form.modelOnlyNonChatHint")}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {!showAllModels && hiddenNonChatCount > 0 && (
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => setShowAllModels(true)}
                        className="inline-flex items-center gap-1 rounded-[2px] border border-rule-strong bg-surface-2 px-2 py-1 font-mono text-[10px] font-medium text-bone hover:border-cobalt-rule hover:text-cobalt-ink"
                      >
                        {t("assistant.settings.form.modelShowAllToggle")}
                      </button>
                    )}
                    {search.trim() && (
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => switchToCustomMode(search.trim())}
                        className="inline-flex items-center gap-1 rounded-[2px] border border-cobalt-rule bg-cobalt-wash px-2 py-1 font-mono text-[10px] font-medium text-cobalt-ink hover:bg-cobalt hover:text-on-accent"
                      >
                        <Pencil size={10} aria-hidden />
                        {t("assistant.settings.form.modelUseTyped", {
                          model: search.trim(),
                        })}
                      </button>
                    )}
                  </div>
                </li>
              ) : (
                filteredModels.map((modelId, index) => {
                  const isSelected = modelId === value;
                  const isHighlighted = index === highlightedIndex;
                  const recommended = isRecommendedModel(modelId, providerKind);
                  const nonChat = showAllModels && isNonChatModel(modelId);
                  return (
                    <li
                      key={modelId}
                      id={`${listboxId}-opt-${index}`}
                      role="option"
                      data-option-index={index}
                      aria-selected={isSelected}
                      onMouseEnter={() => setHighlightedIndex(index)}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => commitModel(modelId)}
                      className={`flex cursor-pointer items-center justify-between gap-2 px-3 py-1.5 font-mono text-xs transition-colors select-none ${
                        isSelected && isHighlighted
                          ? "bg-cobalt-wash text-bone"
                          : isHighlighted
                            ? "bg-surface-3 text-bone"
                            : isSelected
                              ? "bg-cobalt-wash/70 text-bone"
                              : nonChat
                                ? "bg-surface text-bone-subtle"
                                : "bg-surface text-bone-muted"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate">{modelId}</span>
                        {recommended && (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-verdigris-rule bg-verdigris-wash px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.06em] text-verdigris">
                            <GemIcon size={9} aria-hidden />
                            {t("assistant.settings.form.modelRecommendedBadge")}
                          </span>
                        )}
                        {nonChat && (
                          <span className="inline-flex shrink-0 items-center rounded-[2px] border border-rule bg-void/80 px-1 py-0.5 font-mono text-[9px] text-bone-subtle">
                            {t("assistant.settings.form.modelNonChatTag")}
                          </span>
                        )}
                      </span>
                      {isSelected && (
                        <Check size={12} className="shrink-0 text-cobalt-ink" aria-hidden />
                      )}
                    </li>
                  );
                })
              )}
            </ul>

            {/* Pinned free-text fallback footer */}
            <div className="shrink-0 border-t border-rule bg-surface p-1">
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => switchToCustomMode(search.trim() || undefined)}
                className="flex w-full items-center gap-1.5 rounded-[2px] px-2.5 py-1.5 text-left text-xs font-medium text-cobalt-ink transition-colors hover:bg-cobalt-wash"
              >
                <Pencil size={11} aria-hidden />
                <span>{t("assistant.settings.form.modelTypeOther")}</span>
              </button>
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <div className="space-y-1.5">
      {/* Label + refresh / mode toggle row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label
          id={labelId}
          htmlFor={id}
          className="font-mono text-[10px] uppercase tracking-[0.12em] text-bone-subtle"
        >
          {t("assistant.settings.form.modelLabel")}
        </label>

        <div className="flex items-center gap-2">
          {customMode && models.length > 0 && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                setCustomMode(false);
                window.requestAnimationFrame(() => openMenu());
              }}
              className="inline-flex items-center gap-1 font-mono text-[10px] text-cobalt-ink hover:underline disabled:opacity-45"
            >
              <List size={10} aria-hidden />
              {t("assistant.settings.form.modelChooseFromList", {
                count: showAllModels || chatModels.length === 0 ? models.length : chatModels.length,
              })}
            </button>
          )}

          {loading ? (
            <span className="inline-flex items-center gap-1 font-mono text-[10px] text-cobalt-ink">
              <Loader2 size={10} className="animate-spin" aria-hidden />
              {t("assistant.settings.form.modelLoading")}
            </span>
          ) : canFetch && onFetchModels ? (
            <button
              type="button"
              disabled={disabled}
              onClick={onFetchModels}
              className="inline-flex items-center gap-1 rounded-[2px] border border-rule bg-surface px-1.5 py-0.5 font-mono text-[10px] text-bone-muted transition-colors hover:border-cobalt-rule hover:text-cobalt-ink disabled:opacity-45"
            >
              <RefreshCw size={10} aria-hidden />
              {hasLoadedOnce || loadedModels.length > 0
                ? t("assistant.settings.form.modelRefreshButton")
                : t("assistant.settings.form.modelLoadButton")}
            </button>
          ) : null}
        </div>
      </div>

      {useDropdown ? (
        <div ref={containerRef} className="relative">
          <button
            ref={triggerRef}
            id={id}
            type="button"
            role="combobox"
            disabled={disabled}
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-controls={listboxId}
            aria-activedescendant={activeDescendantId}
            aria-labelledby={labelId}
            onClick={() => (open ? closeMenu(false) : openMenu())}
            onKeyDown={handleTriggerKeyDown}
            className="flex h-8 w-full items-center justify-between gap-2 rounded-[2px] border border-rule-strong bg-surface px-2.5 text-left font-mono text-xs text-bone transition-colors hover:border-cobalt-ink/60 focus-visible:border-cobalt-ink focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-45"
          >
            {loading && !value.trim() ? (
              <span className="inline-flex items-center gap-1.5 truncate text-bone-subtle">
                <Loader2 size={11} className="shrink-0 animate-spin text-cobalt-ink" aria-hidden />
                <span>{t("assistant.settings.form.modelLoading")}</span>
              </span>
            ) : value.trim() ? (
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-bone">{value}</span>
                {selectedIsRecommended && (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-verdigris-rule bg-verdigris-wash px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.06em] text-verdigris">
                    <GemIcon size={9} aria-hidden />
                    {t("assistant.settings.form.modelRecommendedBadge")}
                  </span>
                )}
              </span>
            ) : (
              <span className="truncate text-bone-subtle">
                {t("assistant.settings.form.modelSelectPlaceholder")}
              </span>
            )}
            <ChevronDown
              size={13}
              aria-hidden
              className={`shrink-0 text-bone-muted transition-transform duration-150 ${
                open ? "rotate-180 text-cobalt-ink" : ""
              }`}
            />
          </button>

          {popoverPortal}
        </div>
      ) : (
        <input
          ref={customInputRef}
          id={id}
          type="text"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="h-8 w-full rounded-[2px] border border-rule-strong bg-surface px-2.5 font-mono text-xs text-bone placeholder:text-bone-subtle focus:border-cobalt-ink focus:outline-none disabled:opacity-45"
        />
      )}

      {error ? (
        <ErrorAlert error={error} compact onDismiss={onDismissError} />
      ) : suggestedOnly && !loading ? (
        <p className="text-[11px] text-bone-subtle">
          {needsKeyToFetch
            ? t("assistant.settings.form.modelSuggestedNeedsKey")
            : t("assistant.settings.form.modelSuggestedHint")}
        </p>
      ) : !loading && hasLoadedOnce && models.length === 0 ? (
        <p className="text-[11px] text-bone-subtle">
          {t("assistant.settings.form.modelEmptyList")}
        </p>
      ) : needsKeyToFetch && models.length === 0 && !loading ? (
        <p className="text-[11px] text-bone-subtle">
          {t("assistant.settings.form.modelNeedsKeyHint")}
        </p>
      ) : models.length > 0 && !customMode ? (
        <p className="font-mono text-[10px] text-bone-subtle">
          {hiddenNonChatCount > 0 && !showAllModels
            ? t("assistant.settings.form.modelLoadedFilteredCount", {
                count: chatModels.length,
                hidden: hiddenNonChatCount,
              })
            : t("assistant.settings.form.modelLoadedCount", { count: models.length })}
        </p>
      ) : null}
    </div>
  );
}
