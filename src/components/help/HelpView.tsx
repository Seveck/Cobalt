/**
 * Ayuda: the user manual (docs/USER_GUIDE.md, the same text Cobalt's chat reads through its
 * `cobalt_help` tool). Table of contents, accent-insensitive search, and in-app
 * "Llévame ahí" links.
 */
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { LifeBuoy, MessageSquare, ScrollText, Search } from "lucide-react";
import { GemIcon } from "@/components/icons/GemIcon";
import guideEs from "../../../docs/USER_GUIDE.md?raw";
import guideEn from "../../../docs/USER_GUIDE.en.md?raw";
import { AssistantMarkdown } from "@/components/assistant/AssistantMarkdown";
import { AboutCobalt } from "@/components/help/AboutCobalt";
import { useAssistantStore, useUiStore } from "@/stores";

interface GuideSection {
  id: string;
  title: string;
  body: string;
  /** Lowercase, accent-free text for search. */
  haystack: string;
}

function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

function parseGuide(text: string): { intro: string; sections: GuideSection[] } {
  const parts = text.split(/^## /m);
  const intro = (parts.shift() ?? "").replace(/^# .*$/m, "").trim();
  const sections = parts.map((part, i) => {
    const newline = part.indexOf("\n");
    const title = (newline === -1 ? part : part.slice(0, newline)).trim();
    const body = newline === -1 ? "" : part.slice(newline + 1).trim();
    return { id: `help-${i}`, title, body, haystack: normalize(`${title}\n${body}`) };
  });
  return { intro, sections };
}

const NO_CITATIONS: never[] = [];
const ABOUT_ID = "help-about";

export function HelpView() {
  const { t, i18n } = useTranslation();
  const english = (i18n.resolvedLanguage ?? i18n.language).startsWith("en");
  const { intro, sections } = useMemo(() => parseGuide(english ? guideEn : guideEs), [english]);
  const [query, setQuery] = useState("");

  const visible = useMemo(() => {
    const terms = normalize(query).split(/\s+/).filter((w) => w.length >= 2);
    if (terms.length === 0) return sections;
    return sections
      .map((s) => {
        // Inside a matching section keep only the matching feature blocks.
        const blocks = s.body.split(/^(?=### )/m);
        const hits = blocks.filter((b) => terms.every((w) => normalize(`${s.title}\n${b}`).includes(w)));
        return hits.length > 0 ? { ...s, body: hits.join("\n\n") } : null;
      })
      .filter((s): s is GuideSection => s !== null);
  }, [query, sections]);

  // "Acerca de" closes the page after the questions; a search shows it for its own topics.
  const aboutTitle = t("settings.aboutTitle");
  const showAbout = useMemo(() => {
    const terms = normalize(query).split(/\s+/).filter((w) => w.length >= 2);
    if (terms.length === 0) return true;
    const haystack = normalize(`${aboutTitle} ${t("help.aboutKeywords")}`);
    return terms.every((w) => haystack.includes(w));
  }, [aboutTitle, query, t]);

  const askChat = () => useAssistantStore.setState({ panelOpen: true });

  return (
    <div className="flex h-full min-h-0">
      <nav
        aria-label={t("help.contents")}
        className="hidden w-60 shrink-0 overflow-y-auto border-r border-rule bg-surface px-3 py-4 md:block"
      >
        <div className="mb-2 px-2 font-mono text-[10px] uppercase tracking-[0.14em] text-bone-subtle">
          {t("help.contents")}
        </div>
        <ul className="flex flex-col gap-0.5">
          {visible.map((s) => (
            <li key={s.id}>
              <a
                href={`#${s.id}`}
                onClick={(e) => {
                  e.preventDefault();
                  document.getElementById(s.id)?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
                className="block truncate rounded-[2px] px-2 py-1 text-[13px] text-bone-muted transition-colors hover:bg-surface-2 hover:text-bone"
              >
                {s.title}
              </a>
            </li>
          ))}
          {showAbout && (
            <li>
              <a
                href={`#${ABOUT_ID}`}
                onClick={(e) => {
                  e.preventDefault();
                  document.getElementById(ABOUT_ID)?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
                className="block truncate rounded-[2px] px-2 py-1 text-[13px] text-bone-muted transition-colors hover:bg-surface-2 hover:text-bone"
              >
                {aboutTitle}
              </a>
            </li>
          )}
        </ul>
      </nav>

      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-6 py-6">
          <header className="mb-5">
            <div className="flex items-center gap-2">
              <LifeBuoy size={18} className="text-cobalt-ink" aria-hidden />
              <h1 className="font-display text-xl font-semibold tracking-tight text-bone">
                {t("help.title")}
              </h1>
            </div>
            <p className="mt-1.5 text-sm text-bone-muted">{t("help.subtitle")}</p>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <label className="flex min-w-[240px] flex-1 items-center gap-2 rounded-[2px] border border-rule bg-void px-2.5 py-1.5 focus-within:border-cobalt-rule">
                <Search size={14} className="text-bone-subtle" aria-hidden />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("help.search")}
                  aria-label={t("help.search")}
                  className="w-full bg-transparent text-sm text-bone placeholder:text-bone-subtle focus:outline-none"
                />
              </label>
              <button
                type="button"
                onClick={askChat}
                className="inline-flex items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt-wash px-3 py-1.5 font-mono text-[11px] font-semibold text-cobalt-ink transition-colors hover:bg-cobalt hover:text-on-accent focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
              >
                <MessageSquare size={12} aria-hidden />
                {t("help.askChat")}
              </button>
              <button
                type="button"
                onClick={() => useUiStore.getState().setGettingStartedOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-[2px] border border-rule-strong bg-surface-2 px-3 py-1.5 font-mono text-[11px] font-semibold text-bone transition-colors hover:bg-surface-3 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
              >
                <GemIcon size={12} aria-hidden />
                {t("gettingStarted.open")}
              </button>
              <button
                type="button"
                onClick={() => useUiStore.getState().setWhatsNewOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-[2px] border border-rule-strong bg-surface-2 px-3 py-1.5 font-mono text-[11px] font-semibold text-bone transition-colors hover:bg-surface-3 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
              >
                <ScrollText size={12} aria-hidden />
                {t("whatsNew.open")}
              </button>
            </div>
          </header>

          {!query && intro && (
            <div className="mb-6 text-sm">
              <AssistantMarkdown content={intro} citations={NO_CITATIONS} />
            </div>
          )}

          {visible.length === 0 && !showAbout ? (
            <p className="rounded-[2px] border border-rule bg-surface px-4 py-6 text-center text-sm text-bone-muted">
              {t("help.noResults")}
            </p>
          ) : (
            visible.map((s) => (
              <section key={s.id} id={s.id} className="cobalt-selectable mb-8 scroll-mt-4">
                <h2 className="mb-2 border-b border-rule pb-1.5 font-display text-lg font-semibold tracking-tight text-bone">
                  {s.title}
                </h2>
                <div className="text-sm">
                  <AssistantMarkdown content={s.body} citations={NO_CITATIONS} />
                </div>
              </section>
            ))
          )}

          {showAbout && (
            <section id={ABOUT_ID} className="mb-8 scroll-mt-4">
              <h2 className="mb-3 border-b border-rule pb-1.5 font-display text-lg font-semibold tracking-tight text-bone">
                {aboutTitle}
              </h2>
              <AboutCobalt />
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
