/**
 * "Novedades" / "What's new": offline release notes dialog sourced from `src/data/changelog.json`.
 * Opens once automatically after an update (comparing `appInfo.version` against
 * `localStorage["cobalt.lastSeenVersion"]`), never on first install, and can always be reopened
 * from Help to review the current and earlier releases.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Plus, X } from "lucide-react";
import { GemIcon } from "@/components/icons/GemIcon";
import {
  CHANGELOG_RELEASES,
  evaluateWhatsNewOnStartup,
  formatReleaseDate,
  pickLocalizedItems,
  resolveChangelogLanguage,
  selectChangelogView,
  type ChangelogLanguage,
  type ChangelogRelease,
} from "@/lib/changelog";
import { usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";
import { useSettingsStore, useUiStore } from "@/stores";

const CLOSE_DURATION_MS = 220;

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "textarea:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.getAttribute("aria-hidden") !== "true" && el.getClientRects().length > 0,
  );
}

/**
 * Mounted across the whole app lifecycle so it can record once, when settings first load, whether
 * onboarding was already completed at app start; then checks once per version and hosts the dialog.
 */
export function WhatsNewHost() {
  const open = useUiStore((s) => s.whatsNewOpen);
  const setOpen = useUiStore((s) => s.setWhatsNewOpen);
  const appInfo = useUiStore((s) => s.appInfo);
  const onboardingCompleted = useSettingsStore((s) => s.settings.onboarding_completed);
  const loaded = useSettingsStore((s) => s.loaded);
  const onboardedAtStartRef = useRef<boolean | null>(null);

  useEffect(() => {
    if (!loaded) return;
    if (onboardedAtStartRef.current === null) {
      onboardedAtStartRef.current = onboardingCompleted;
    }
    if (!onboardingCompleted || !appInfo?.version) return;
    if (
      evaluateWhatsNewOnStartup(appInfo.version, CHANGELOG_RELEASES, {
        onboardedAtStart: onboardedAtStartRef.current,
      })
    ) {
      setOpen(true);
    }
  }, [appInfo?.version, loaded, onboardingCompleted, setOpen]);

  return (
    <WhatsNewDialog
      open={open}
      currentVersion={appInfo?.version ?? null}
      onClose={() => setOpen(false)}
    />
  );
}

export interface WhatsNewDialogProps {
  open: boolean;
  currentVersion: string | null;
  onClose: () => void;
}

export function WhatsNewDialog({ open, currentVersion, onClose }: WhatsNewDialogProps) {
  const { t, i18n } = useTranslation();
  const reducedMotion = usePrefersReducedMotion();
  const titleId = useId();

  const dialogRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const [mounted, setMounted] = useState(open);
  const [visible, setVisible] = useState(open && reducedMotion);

  useEffect(() => {
    if (open) {
      setMounted(true);
      if (reducedMotion) {
        setVisible(true);
        return undefined;
      }
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setVisible(true);
        });
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        if (raf2 !== 0) window.cancelAnimationFrame(raf2);
      };
    }

    setVisible(false);
    if (!mounted) return undefined;
    if (reducedMotion) {
      setMounted(false);
      return undefined;
    }
    const timer = window.setTimeout(() => setMounted(false), CLOSE_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [mounted, open, reducedMotion]);

  // Save/restore focus and trap keyboard focus while open.
  useEffect(() => {
    if (!open || !mounted) return undefined;

    if (!previousFocusRef.current && document.activeElement instanceof HTMLElement) {
      previousFocusRef.current = document.activeElement;
    }

    const focusInitial = window.requestAnimationFrame(() => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      if (!dialog.contains(document.activeElement)) {
        if (closeButtonRef.current) {
          closeButtonRef.current.focus();
        } else {
          dialog.focus();
        }
      }
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }

      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;

      const focusables = getFocusableElements(dialog);
      if (focusables.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;

      if (!dialog.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first?.focus();
      }
    };

    const handleFocusIn = (event: FocusEvent) => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      if (event.target instanceof Node && !dialog.contains(event.target)) {
        const focusables = getFocusableElements(dialog);
        (focusables[0] ?? dialog).focus();
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("focusin", handleFocusIn);

    return () => {
      window.cancelAnimationFrame(focusInitial);
      window.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("focusin", handleFocusIn);
    };
  }, [mounted, onClose, open]);

  // Restore focus to the trigger element once closing starts (or on unmount).
  useEffect(() => {
    if (open) return undefined;
    const prev = previousFocusRef.current;
    if (prev) {
      previousFocusRef.current = null;
      if (prev.isConnected) {
        prev.focus();
      }
    }
    return undefined;
  }, [open]);

  useEffect(() => {
    return () => {
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev?.isConnected) {
        prev.focus();
      }
    };
  }, []);

  const lang = resolveChangelogLanguage(i18n.resolvedLanguage ?? i18n.language);
  const { current, earlier } = useMemo(
    () => selectChangelogView(currentVersion, CHANGELOG_RELEASES),
    [currentVersion],
  );

  if (!mounted) return null;

  const currentDate = formatReleaseDate(current?.date, lang);
  const currentHasItems =
    current !== null &&
    (pickLocalizedItems(current.new, lang).length > 0 ||
      pickLocalizedItems(current.fixed, lang).length > 0);

  return (
    <div
      aria-hidden={!open || undefined}
      onPointerDown={(event) => {
        if (open && event.target === event.currentTarget) {
          onClose();
        }
      }}
      className={`fixed inset-0 z-[70] flex items-center justify-center bg-void/75 p-4 backdrop-blur-sm ${
        reducedMotion ? "" : "transition-opacity duration-[220ms] ease-[cubic-bezier(0.16,1,0.3,1)]"
      } ${visible ? "opacity-100" : "opacity-0"} ${
        open ? "pointer-events-auto" : "pointer-events-none"
      }`}
    >
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        style={{ boxShadow: "var(--cobalt-shadow-elevated)" }}
        className={`flex max-h-[min(40rem,88vh)] w-full max-w-xl flex-col rounded-[2px] border border-rule bg-surface text-bone outline-none ${
          reducedMotion
            ? ""
            : `transition-[opacity,transform] duration-[220ms] ease-[cubic-bezier(0.16,1,0.3,1)] ${
                visible ? "translate-y-0 scale-100 opacity-100" : "translate-y-2 scale-[0.985] opacity-0"
              }`
        }`}
      >
        <header className="flex items-start justify-between gap-3 border-b border-rule px-5 py-4">
          <div className="min-w-0">
            <h2
              id={titleId}
              className="flex items-center gap-2 font-display text-lg font-semibold tracking-tight text-bone"
            >
              <GemIcon size={16} className="shrink-0 text-cobalt-ink" aria-hidden />
              <span>
                {current ? t("whatsNew.title", { version: current.version }) : t("whatsNew.open")}
              </span>
            </h2>
            {currentDate && (
              <p className="mt-1 font-mono text-[11px] text-bone-subtle">{currentDate}</p>
            )}
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label={t("common.close")}
            className="rounded-[2px] p-1 text-bone-subtle transition-colors hover:bg-surface-2 hover:text-bone focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
          >
            <X size={15} aria-hidden />
          </button>
        </header>

        <div
          tabIndex={0}
          role="region"
          aria-label={t("whatsNew.notesRegion")}
          className="cobalt-selectable min-h-0 flex-1 overflow-y-auto px-5 py-4 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none focus-visible:ring-inset"
        >
          {current && currentHasItems ? (
            <ReleaseSections release={current} lang={lang} />
          ) : (
            <p className="rounded-[2px] border border-rule bg-void px-3.5 py-3 text-xs text-bone-muted">
              {t("whatsNew.empty")}
            </p>
          )}

          {earlier.length > 0 && (
            <div className="mt-6 space-y-5 border-t border-rule pt-5">
              <h3 className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-bone-subtle">
                {t("whatsNew.earlierVersions")}
              </h3>
              <div className="space-y-5">
                {earlier.map((release) => {
                  const dateLabel = formatReleaseDate(release.date, lang);
                  return (
                    <article
                      key={release.version}
                      className="space-y-3 border-b border-rule/70 pb-5 last:border-b-0 last:pb-0"
                    >
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <h4 className="font-mono text-xs font-semibold text-bone">
                          v{release.version}
                        </h4>
                        {dateLabel && (
                          <span className="font-mono text-[11px] text-bone-subtle">
                            {dateLabel}
                          </span>
                        )}
                      </div>
                      <ReleaseSections release={release} lang={lang} compact />
                    </article>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <footer className="flex items-center justify-end gap-2 border-t border-rule px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt px-3.5 py-1.5 font-mono text-xs font-semibold text-on-accent transition-colors hover:bg-cobalt-bright focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
          >
            {t("whatsNew.gotIt")}
          </button>
        </footer>
      </section>
    </div>
  );
}

interface ReleaseSectionsProps {
  release: ChangelogRelease;
  lang: ChangelogLanguage;
  compact?: boolean;
}

function ReleaseSections({ release, lang, compact = false }: ReleaseSectionsProps) {
  const { t } = useTranslation();
  const newItems = pickLocalizedItems(release.new, lang);
  const fixedItems = pickLocalizedItems(release.fixed, lang);
  const GroupHeading = compact ? "h5" : "h3";

  return (
    <div className={compact ? "space-y-3.5" : "space-y-5"}>
      {newItems.length > 0 && (
        <section className="space-y-2">
          <GroupHeading className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-cobalt-ink">
            <Plus size={12} aria-hidden />
            <span>{t("whatsNew.new")}</span>
          </GroupHeading>
          <ul className="space-y-2">
            {newItems.map((item, idx) => (
              <li
                key={idx}
                className={`flex items-start gap-2.5 leading-relaxed ${
                  compact ? "text-xs text-bone-muted" : "text-[13px] text-bone"
                }`}
              >
                <span
                  aria-hidden
                  className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-cobalt-ink"
                />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {fixedItems.length > 0 && (
        <section className="space-y-2">
          <GroupHeading className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-verdigris">
            <Check size={12} aria-hidden />
            <span>{t("whatsNew.fixed")}</span>
          </GroupHeading>
          <ul className="space-y-2">
            {fixedItems.map((item, idx) => (
              <li
                key={idx}
                className={`flex items-start gap-2.5 leading-relaxed ${
                  compact ? "text-xs text-bone-muted" : "text-[13px] text-bone"
                }`}
              >
                <span
                  aria-hidden
                  className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-verdigris"
                />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
