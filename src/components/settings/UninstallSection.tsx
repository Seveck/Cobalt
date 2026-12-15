/**
 * Ajustes → Desinstalar Cobalt (contract v1.29.0, v1.49.0). Lists what Cobalt installed on this
 * computer, offers a full backup first, asks for a typed confirmation, removes everything
 * and explains how to remove the program itself.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Check, ExternalLink, Loader2, LogOut, Trash2, X } from "lucide-react";
import { ErrorAlert } from "@/components/ui";
import { backendCall } from "@/lib/backend";
import { pickSavePath } from "@/lib/dialogs";
import { formatAiClientName } from "@/lib/format";
import { toDisplayError } from "@/lib/friendlyError";
import { useUiStore } from "@/stores";
import type { UninstallItem, UninstallPlan, UninstallReport } from "@/types/contracts";

type DataChoice = "backup" | "delete" | "keep";
type Step =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "review"; plan: UninstallPlan }
  | { kind: "running"; phase: "backup" | "remove" }
  | { kind: "done"; report: UninstallReport; backupPath: string | null; keptData: boolean };

export function UninstallSection({ index }: { index: string }) {
  const { t } = useTranslation();
  const os = useUiStore((s) => s.appInfo?.os ?? "");
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [choice, setChoice] = useState<DataChoice>("backup");
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [openingUninstaller, setOpeningUninstaller] = useState(false);
  const [uninstallerUnavailable, setUninstallerUnavailable] = useState(false);
  const confirmWord = t("settings.uninstall.confirmWord");

  const itemLabel = (item: UninstallItem): string => {
    const k = item.kind;
    switch (k.type) {
      case "connector":
        return t("settings.uninstall.item.connector", { client: formatAiClientName(k.client) });
      case "global_instructions":
        return t("settings.uninstall.item.globalInstructions", { client: formatAiClientName(k.client) });
      case "session_hooks":
        return t("settings.uninstall.item.sessionHooks", { client: formatAiClientName(k.client) });
      case "git_hook":
        return t("settings.uninstall.item.gitHook");
      case "autostart":
      case "autostart_registry":
        return t("settings.uninstall.item.autostart");
      case "desktop_launcher":
        return t("settings.uninstall.item.launcher");
      case "data_directory":
        return t("settings.uninstall.item.data");
    }
  };

  const start = async () => {
    setError(null);
    setTyped("");
    setChoice("backup");
    setOpeningUninstaller(false);
    setUninstallerUnavailable(false);
    setStep({ kind: "loading" });
    try {
      setStep({ kind: "review", plan: await backendCall("plan_uninstall", {}) });
    } catch (err) {
      setError(err);
      setStep({ kind: "idle" });
    }
  };

  const run = async () => {
    setError(null);
    let backupPath: string | null = null;
    if (choice === "backup") {
      backupPath = await pickSavePath({
        defaultPath: `cobalt-${new Date().toISOString().slice(0, 10)}.cobalt-backup`,
        filters: [{ name: "Cobalt Backup", extensions: ["cobalt-backup"] }],
      });
      if (!backupPath) return; // cancelled: nothing removed
      setStep({ kind: "running", phase: "backup" });
      try {
        await backendCall("export_backup", { dest_path: backupPath, password: null, include_history: true });
      } catch (err) {
        // Never delete anything when the backup failed.
        setError(toDisplayError(err, t, "export_backup"));
        setStep({ kind: "idle" });
        return;
      }
    }
    setStep({ kind: "running", phase: "remove" });
    try {
      const report = await backendCall("run_uninstall", { keep_data: choice === "keep" });
      setStep({ kind: "done", report, backupPath, keptData: choice === "keep" });
    } catch (err) {
      setError(err);
      setStep({ kind: "idle" });
    }
  };

  const normalizedOs = os.toLowerCase();
  const isWindows = normalizedOs.includes("windows");
  const isMac = normalizedOs.includes("mac") || normalizedOs.includes("darwin");
  const programHint = isWindows
    ? t("settings.uninstall.programWindows")
    : isMac
      ? t("settings.uninstall.programMac")
      : t("settings.uninstall.programLinux");
  const showUninstallerButton = (isWindows || isMac) && !uninstallerUnavailable;

  const openAppUninstaller = async () => {
    setOpeningUninstaller(true);
    try {
      const opened = await backendCall("open_app_uninstaller", {});
      if (!opened) {
        setUninstallerUnavailable(true);
      }
    } catch {
      setUninstallerUnavailable(true);
    } finally {
      setOpeningUninstaller(false);
    }
  };

  return (
    <section className="rounded-[2px] border border-cinnabar-rule bg-surface">
      <div className="border-b border-rule px-5 py-3">
        <h2 className="flex items-center gap-2 font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-bone-subtle">
          <Trash2 size={13} className="text-cinnabar" aria-hidden />
          {index} — {t("settings.uninstall.title")}
        </h2>
      </div>
      <div className="space-y-3 p-5 text-xs leading-relaxed">
        <p className="text-bone-muted">{t("settings.uninstall.explain")}</p>

        {error !== null && (
          <ErrorAlert error={toDisplayError(error, t, "run_uninstall")} compact onDismiss={() => setError(null)} />
        )}

        {(step.kind === "idle" || step.kind === "loading") && (
          <button
            type="button"
            onClick={() => void start()}
            disabled={step.kind === "loading"}
            className="inline-flex items-center gap-1.5 rounded-[2px] border border-cinnabar-rule px-3 py-1.5 font-mono text-[11px] text-cinnabar transition-colors hover:bg-cinnabar-wash disabled:opacity-50 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
          >
            {step.kind === "loading" ? <Loader2 size={12} className="animate-spin" aria-hidden /> : <Trash2 size={12} aria-hidden />}
            {t("settings.uninstall.start")}
          </button>
        )}

        {step.kind === "review" && (
          <div className="space-y-4 rounded-[2px] border border-cinnabar-rule bg-cinnabar-wash p-4 text-bone">
            <div>
              <div className="mb-1.5 font-medium">{t("settings.uninstall.willRemove")}</div>
              {step.plan.items.length === 0 ? (
                <p className="text-bone-muted">{t("settings.uninstall.nothing")}</p>
              ) : (
                <ul className="space-y-1">
                  {step.plan.items.map((item) => (
                    <li key={`${item.kind.type}:${item.path}`} className="flex gap-2">
                      <span className="text-cinnabar">•</span>
                      <span>
                        {itemLabel(item)}
                        <span className="ml-1.5 break-all font-mono text-[10px] text-bone-subtle">{item.path}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <fieldset className="space-y-1.5">
              <legend className="mb-1.5 font-medium">{t("settings.uninstall.keepQuestion")}</legend>
              {(["backup", "delete", "keep"] as const).map((value) => (
                <label
                  key={value}
                  className={`relative flex cursor-pointer items-start gap-2.5 rounded-[2px] border px-3 py-2 transition-colors ${
                    choice === value
                      ? "border-cinnabar-rule bg-void"
                      : "border-transparent hover:border-rule"
                  }`}
                >
                  <input
                    type="radio"
                    name="uninstall-data"
                    checked={choice === value}
                    onChange={() => setChoice(value)}
                    className="peer sr-only"
                  />
                  <span
                    aria-hidden
                    className={`mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border transition-colors peer-focus-visible:ring-1 peer-focus-visible:ring-cobalt-ink ${
                      choice === value ? "border-cinnabar" : "border-bone-subtle"
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full bg-cinnabar transition-transform duration-200 ease-out ${
                        choice === value ? "scale-100" : "scale-0"
                      }`}
                    />
                  </span>
                  <span>
                    {t(`settings.uninstall.choice.${value}`)}
                    <span className="block text-bone-subtle">{t(`settings.uninstall.choice.${value}Hint`)}</span>
                  </span>
                </label>
              ))}
            </fieldset>

            <div className="flex items-start gap-2 text-cinnabar">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden />
              <span>{t(choice === "keep" ? "settings.uninstall.warningKeep" : "settings.uninstall.warning")}</span>
            </div>

            <label className="block">
              <span className="mb-1 block">{t("settings.uninstall.typeToConfirm", { word: confirmWord })}</span>
              <input
                type="text"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                className="w-56 rounded-[2px] border border-rule bg-void px-2.5 py-1.5 font-mono text-xs text-bone focus:border-cinnabar-rule focus:outline-none"
              />
            </label>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={typed.trim().toUpperCase() !== confirmWord.toUpperCase()}
                onClick={() => void run()}
                className="inline-flex items-center gap-1.5 rounded-[2px] border border-cinnabar-rule bg-cinnabar px-3 py-1.5 font-mono text-[11px] font-semibold text-on-accent hover:opacity-90 disabled:opacity-40 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
              >
                <Trash2 size={12} aria-hidden />
                {t(choice === "backup" ? "settings.uninstall.runWithBackup" : "settings.uninstall.run")}
              </button>
              <button
                type="button"
                onClick={() => setStep({ kind: "idle" })}
                className="inline-flex items-center gap-1.5 rounded-[2px] border border-rule px-3 py-1.5 font-mono text-[11px] text-bone-muted hover:text-bone focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
              >
                <X size={12} aria-hidden />
                {t("settings.uninstall.cancel")}
              </button>
            </div>
          </div>
        )}

        {step.kind === "running" && (
          <div className="flex items-center gap-2 text-bone">
            <Loader2 size={14} className="animate-spin" aria-hidden />
            {t(step.phase === "backup" ? "settings.uninstall.savingBackup" : "settings.uninstall.removing")}
          </div>
        )}

        {step.kind === "done" && (
          <div className="cobalt-panel-enter-down space-y-3 rounded-[2px] border border-rule bg-void p-4 text-bone">
            <div className="flex items-center gap-2 font-medium text-verdigris">
              <Check size={14} aria-hidden />
              {t("settings.uninstall.doneTitle", {
                count: step.report.items.filter((r) => r.outcome.status === "removed").length,
              })}
            </div>
            {step.backupPath && (
              <p>
                {t("settings.uninstall.backupSaved")}{" "}
                <span className="break-all font-mono text-[11px] text-bone-muted">{step.backupPath}</span>
              </p>
            )}
            {step.report.items.some((r) => r.outcome.status === "failed") && (
              <div className="text-cinnabar">
                <div className="mb-1">{t("settings.uninstall.someFailed")}</div>
                <ul className="space-y-0.5">
                  {step.report.items
                    .filter((r) => r.outcome.status === "failed")
                    .map((r) => (
                      <li key={`${r.item.kind.type}:${r.item.path}`} className="break-all font-mono text-[10px]">
                        {itemLabel(r.item)} — {r.item.path}
                        {r.outcome.status === "failed" ? ` (${r.outcome.error})` : ""}
                      </li>
                    ))}
                </ul>
              </div>
            )}
            <p className="text-bone-muted">{t("settings.uninstall.restartAisNote")}</p>
            <div className="flex items-start gap-2 rounded-[2px] border border-ochre-rule bg-ochre-wash p-3.5">
              <AlertTriangle size={14} className="mt-0.5 shrink-0 text-ochre" aria-hidden />
              <div className="min-w-0 space-y-2">
                <div className="font-medium text-ochre">{t("settings.uninstall.removeProgramTitle")}</div>
                <p className="text-bone-muted">{programHint}</p>
                {showUninstallerButton && (
                  <button
                    type="button"
                    disabled={openingUninstaller}
                    onClick={() => void openAppUninstaller()}
                    className="inline-flex items-center gap-1.5 rounded-[2px] border border-ochre-rule bg-void px-3 py-1.5 font-mono text-[11px] font-medium text-ochre transition-colors duration-200 ease-out hover:bg-ochre hover:text-void disabled:opacity-50 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
                  >
                    {openingUninstaller ? (
                      <Loader2 size={12} className="animate-spin" aria-hidden />
                    ) : (
                      <ExternalLink size={12} aria-hidden />
                    )}
                    {t(isWindows ? "settings.uninstall.openUninstallerWindows" : "settings.uninstall.openUninstallerMac")}
                  </button>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void backendCall("quit_app", {})}
              className="inline-flex items-center gap-1.5 rounded-[2px] border border-rule px-3 py-1.5 font-mono text-[11px] text-bone transition-colors duration-200 ease-out hover:border-cobalt-rule focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
            >
              <LogOut size={12} aria-hidden />
              {t("settings.uninstall.quit")}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
