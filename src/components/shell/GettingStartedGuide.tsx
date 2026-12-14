/**
 * "Empieza con Cobalt": a three-step guide for people who just installed Cobalt and don't
 * know where to start. 1) connect the AIs found on this computer, each with the global
 * instructions that teach it when to use its memory; 2) check it works with a prompt to
 * paste, watching for the first real AI call; 3) put something in: a first note or a folder.
 * Opens once after setup (and for existing installs that never saw it); reopen from Help.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Check,
  CheckCircle2,
  Copy,
  FolderPlus,
  Loader2,
  PlugZap,
  Radio,
  X,
} from "lucide-react";
import { GemIcon } from "@/components/icons/GemIcon";
import { backendCall } from "@/lib/backend";
import { copyToClipboard } from "@/lib/dialogs";
import { formatAiClientName } from "@/lib/format";
import { toDisplayError, type DisplayError } from "@/lib/friendlyError";
import { useSettingsStore, useUiStore } from "@/stores";
import { ErrorAlert, Toggle } from "@/components/ui";
import type { AiClient, CaptureStatus, ConnectorStatus } from "@/types/contracts";

/** Set once the guide is finished or skipped; it then only opens from Help. */
export const GETTING_STARTED_STORAGE_KEY = "cobalt.gettingStartedDone";
const POLL_MS = 3000;

type Step = "connect" | "test" | "fill";
const STEPS: Step[] = ["connect", "test", "fill"];

function markDone() {
  try {
    window.localStorage.setItem(GETTING_STARTED_STORAGE_KEY, "1");
  } catch {
    // Storage unavailable: the guide may show again next time.
  }
}

function alreadyDone(): boolean {
  try {
    return window.localStorage.getItem(GETTING_STARTED_STORAGE_KEY) === "1";
  } catch {
    return true;
  }
}

/** Mounted in the main shell (after setup): opens the guide once, then renders it when open. */
export function GettingStartedHost() {
  const open = useUiStore((s) => s.gettingStartedOpen);
  const setOpen = useUiStore((s) => s.setGettingStartedOpen);
  const onboardingCompleted = useSettingsStore((s) => s.settings.onboarding_completed);
  const loaded = useSettingsStore((s) => s.loaded);

  useEffect(() => {
    if (loaded && onboardingCompleted && !alreadyDone()) {
      const timer = window.setTimeout(() => setOpen(true), 900);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [loaded, onboardingCompleted, setOpen]);

  if (!open) return null;
  return (
    <GettingStartedGuide
      onClose={() => {
        markDone();
        setOpen(false);
      }}
    />
  );
}

function GettingStartedGuide({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [step, setStep] = useState<Step>("connect");
  const [shown, setShown] = useState(false);
  const openedAt = useRef(new Date().toISOString());

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => setShown(true));
    return () => window.cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const index = STEPS.indexOf(step);
  const next = () => setStep(STEPS[Math.min(index + 1, STEPS.length - 1)] ?? "fill");

  return (
    <div
      className={`fixed inset-0 z-[70] flex items-center justify-center bg-void/75 p-4 backdrop-blur-sm transition-opacity duration-300 ease-out ${
        shown ? "opacity-100" : "opacity-0"
      }`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="getting-started-title"
    >
      <section
        className={`flex h-[min(40rem,90vh)] w-full max-w-xl flex-col rounded-[2px] border border-rule bg-surface shadow-2xl transition-transform duration-300 ease-out ${
          shown ? "translate-y-0" : "translate-y-2"
        }`}
      >
        <header className="flex items-start justify-between gap-3 border-b border-rule px-5 py-4">
          <div>
            <h2
              id="getting-started-title"
              className="flex items-center gap-2 font-display text-lg font-semibold tracking-tight text-bone"
            >
              <GemIcon size={16} className="text-cobalt-ink" aria-hidden />
              {t("gettingStarted.title")}
            </h2>
            <p className="mt-1 text-xs text-bone-muted">{t("gettingStarted.subtitle")}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("gettingStarted.skip")}
            className="rounded-[2px] p-1 text-bone-subtle transition-colors hover:text-bone"
          >
            <X size={15} aria-hidden />
          </button>
        </header>

        <nav aria-label={t("gettingStarted.stepsLabel")} className="flex gap-1 border-b border-rule px-5 py-2.5">
          {STEPS.map((s, i) => (
            <button
              key={s}
              type="button"
              onClick={() => setStep(s)}
              aria-current={s === step ? "step" : undefined}
              className={`flex flex-1 items-center gap-1.5 rounded-[2px] px-2 py-1 text-left font-mono text-[11px] transition-colors ${
                s === step ? "bg-cobalt-wash text-cobalt-ink" : "text-bone-muted hover:text-bone"
              }`}
            >
              <span
                className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-[9px] ${
                  i < index ? "border-cobalt-ink bg-cobalt-ink text-on-accent" : "border-current"
                }`}
              >
                {i < index ? <Check size={9} aria-hidden /> : i + 1}
              </span>
              {t(`gettingStarted.steps.${s}`)}
            </button>
          ))}
        </nav>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {step === "connect" && <ConnectStep />}
          {step === "test" && <TestStep since={openedAt.current} />}
          {step === "fill" && <FillStep onDone={onClose} />}
        </div>

        <footer className="flex items-center justify-between gap-2 border-t border-rule px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="font-mono text-[11px] text-bone-subtle transition-colors hover:text-bone"
          >
            {t("gettingStarted.skip")}
          </button>
          {step === "fill" ? (
            <button type="button" onClick={onClose} className={primaryButton}>
              {t("gettingStarted.finish")}
            </button>
          ) : (
            <button type="button" onClick={next} className={primaryButton}>
              {t("gettingStarted.next")}
            </button>
          )}
        </footer>
      </section>
    </div>
  );
}

const primaryButton =
  "inline-flex items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt px-3.5 py-1.5 font-mono text-xs font-semibold text-on-accent transition-colors hover:bg-cobalt-bright focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none disabled:opacity-45";
const secondaryButton =
  "inline-flex items-center gap-1.5 rounded-[2px] border border-rule-strong bg-surface-2 px-3 py-1.5 font-mono text-[11px] font-semibold text-bone transition-colors hover:bg-surface-3 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none disabled:opacity-45";

/** Step 1: one switch per AI found here; on = connected + global instructions. */
function ConnectStep() {
  const { t } = useTranslation();
  const openConnectorsSection = useUiStore((s) => s.openConnectorsSection);
  const setGettingStartedOpen = useUiStore((s) => s.setGettingStartedOpen);
  const [connectors, setConnectors] = useState<ConnectorStatus[] | null>(null);
  const [captures, setCaptures] = useState<CaptureStatus[]>([]);
  const [busy, setBusy] = useState<AiClient | null>(null);
  const [error, setError] = useState<DisplayError | null>(null);
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(async () => {
    try {
      const [list, capture] = await Promise.all([
        backendCall("list_connectors"),
        backendCall("list_capture_integrations"),
      ]);
      setConnectors(list);
      setCaptures(capture);
    } catch (err: unknown) {
      setError(toDisplayError(err, t, "list_connectors"));
      setConnectors([]);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const instructions = (client: AiClient) =>
    captures.find((c) => c.integration === "global_instructions" && c.client === client);

  const toggle = async (client: AiClient, enable: boolean) => {
    setBusy(client);
    setError(null);
    try {
      await backendCall("toggle_connector", { client, enable });
      const rules = instructions(client);
      if (rules?.supported && rules.enabled !== enable) {
        await backendCall("toggle_capture_integration", {
          integration: "global_instructions",
          client,
          project_id: null,
          enable,
        });
      }
      await load();
    } catch (err: unknown) {
      setError(toDisplayError(err, t, "toggle_connector"));
    } finally {
      setBusy(null);
    }
  };

  const detected = useMemo(() => (connectors ?? []).filter((c) => c.detected), [connectors]);
  const rows = showAll ? (connectors ?? []) : detected;

  return (
    <div className="space-y-3">
      <p className="text-sm text-bone">{t("gettingStarted.connect.intro")}</p>
      <p className="text-xs text-bone-muted">{t("gettingStarted.connect.what")}</p>
      <ErrorAlert error={error} compact />
      {connectors === null ? (
        <p className="flex items-center gap-2 text-xs text-bone-muted">
          <Loader2 size={12} className="animate-spin" aria-hidden />
          {t("gettingStarted.connect.searching")}
        </p>
      ) : (
        <>
          {detected.length === 0 && !showAll && (
            <p className="rounded-[2px] border border-rule bg-void px-3 py-2 text-xs text-bone-muted">
              {t("gettingStarted.connect.noneFound")}
            </p>
          )}
          <ul className="space-y-1.5">
            {rows.map((c) => {
              const on = c.connected;
              const rules = instructions(c.client);
              return (
                <li
                  key={c.client}
                  className="flex items-center justify-between gap-3 rounded-[2px] border border-rule bg-void px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="text-sm text-bone">{formatAiClientName(c.client)}</p>
                    <p className="text-[11px] text-bone-subtle">
                      {!c.detected
                        ? t("gettingStarted.connect.notInstalled")
                        : on
                          ? rules?.enabled
                            ? t("gettingStarted.connect.connectedWithRules")
                            : t("gettingStarted.connect.connected")
                          : t("gettingStarted.connect.notConnected")}
                    </p>
                  </div>
                  {busy === c.client ? (
                    <Loader2 size={14} className="animate-spin text-bone-muted" aria-hidden />
                  ) : (
                    <Toggle
                      checked={on}
                      disabled={busy !== null || !c.detected}
                      onChange={(enable) => void toggle(c.client, enable)}
                      ariaLabel={formatAiClientName(c.client)}
                    />
                  )}
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className="font-mono text-[11px] text-cobalt-ink hover:underline"
            >
              {showAll ? t("gettingStarted.connect.showDetected") : t("gettingStarted.connect.showAll")}
            </button>
            <button
              type="button"
              onClick={() => {
                setGettingStartedOpen(false);
                openConnectorsSection("ai_tools");
              }}
              className="font-mono text-[11px] text-bone-muted hover:text-bone"
            >
              {t("gettingStarted.connect.otherAi")}
            </button>
          </div>
          <p className="flex items-start gap-1.5 text-[11px] text-bone-muted">
            <PlugZap size={12} className="mt-0.5 shrink-0 text-cobalt-ink" aria-hidden />
            {t("gettingStarted.connect.restart")}
          </p>
        </>
      )}
    </div>
  );
}

/** Step 2: a prompt to paste, and a live check for the first call from a real AI. */
function TestStep({ since }: { since: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const [client, setClient] = useState<string | null>(null);
  const prompt = t("gettingStarted.test.prompt");

  useEffect(() => {
    if (client) return undefined;
    let cancelled = false;
    const check = async () => {
      try {
        const page = await backendCall("query_telemetry", {
          client_name: null,
          project_id: null,
          operations: [],
          from: since,
          to: null,
          text: null,
          limit: 20,
          offset: 0,
        });
        const call = page.items.find((log) => !log.client_name.toLowerCase().startsWith("cobalt"));
        if (call && !cancelled) setClient(formatAiClientName(call.client_name));
      } catch {
        // Keep waiting; the check is best effort.
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [client, since]);

  return (
    <div className="space-y-3">
      <p className="text-sm text-bone">{t("gettingStarted.test.intro")}</p>
      <div className="relative rounded-[2px] border border-rule bg-void p-3 pr-24 font-mono text-[12px] leading-relaxed text-bone">
        {prompt}
        <button
          type="button"
          onClick={() =>
            void copyToClipboard(prompt).then((ok) => {
              if (ok) {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1800);
              }
            })
          }
          className={`absolute top-2 right-2 ${secondaryButton}`}
        >
          {copied ? <Check size={11} aria-hidden /> : <Copy size={11} aria-hidden />}
          {copied ? t("report.copied") : t("gettingStarted.test.copy")}
        </button>
      </div>
      <div
        role="status"
        className={`flex items-center gap-2 rounded-[2px] border px-3 py-2 text-xs transition-colors duration-300 ease-out ${
          client
            ? "border-cobalt-rule bg-cobalt-wash text-bone"
            : "border-rule bg-void text-bone-muted"
        }`}
      >
        {client ? (
          <CheckCircle2 size={14} className="shrink-0 text-cobalt-ink" aria-hidden />
        ) : (
          <Radio size={14} className="shrink-0 animate-pulse text-bone-subtle" aria-hidden />
        )}
        {client ? t("gettingStarted.test.works", { client }) : t("gettingStarted.test.waiting")}
      </div>
      <p className="text-[11px] text-bone-muted">{t("gettingStarted.test.after")}</p>
    </div>
  );
}

/** Step 3: a first note right here, or a folder through the importer. */
function FillStep({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const openToolsTab = useUiStore((s) => s.openToolsTab);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<DisplayError | null>(null);

  const save = async () => {
    if (!note.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await backendCall("submit_quick_note", { content: note.trim(), project_id: null });
      setSaved(true);
      setNote("");
    } catch (err: unknown) {
      setError(toDisplayError(err, t, "submit_quick_note"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-bone">{t("gettingStarted.fill.intro")}</p>

      <div className="space-y-2">
        <label htmlFor="getting-started-note" className="text-xs font-semibold text-bone">
          {t("gettingStarted.fill.noteLabel")}
        </label>
        <textarea
          id="getting-started-note"
          value={note}
          onChange={(e) => {
            setNote(e.target.value);
            setSaved(false);
          }}
          rows={3}
          placeholder={t("gettingStarted.fill.notePlaceholder")}
          className="w-full resize-none rounded-[2px] border border-rule-strong bg-void px-3 py-2 text-xs text-bone placeholder:text-bone-subtle focus:border-cobalt-ink focus:outline-none"
        />
        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={saving || !note.trim()}
            onClick={() => void save()}
            className={secondaryButton}
          >
            {saving && <Loader2 size={11} className="animate-spin" aria-hidden />}
            {t("gettingStarted.fill.saveNote")}
          </button>
          {saved && (
            <span role="status" className="flex items-center gap-1 text-xs text-bone-muted">
              <CheckCircle2 size={12} className="text-cobalt-ink" aria-hidden />
              {t("gettingStarted.fill.noteSaved")}
            </span>
          )}
        </div>
        <ErrorAlert error={error} compact />
      </div>

      <div className="space-y-2 border-t border-rule pt-4">
        <p className="text-xs font-semibold text-bone">{t("gettingStarted.fill.folderLabel")}</p>
        <p className="text-xs text-bone-muted">{t("gettingStarted.fill.folderHint")}</p>
        <button
          type="button"
          onClick={() => {
            openToolsTab("importer");
            onDone();
          }}
          className={secondaryButton}
        >
          <FolderPlus size={12} aria-hidden />
          {t("gettingStarted.fill.addFolder")}
        </button>
      </div>
    </div>
  );
}
