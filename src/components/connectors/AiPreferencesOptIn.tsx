/**
 * Conectores → Herramientas → "Preferencias guardadas por IA" (contract v1.30.0).
 * Off by default: an AI can only PROPOSE a preference (it waits in the inbox). Turning on direct
 * saves is an explicit, warned opt-in: the user reads the consequences, accepts responsibility
 * and types a confirmation word. Turning it off again needs no confirmation.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Loader2, ShieldAlert, ShieldCheck } from "lucide-react";
import { toDisplayError, type DisplayError } from "@/lib/friendlyError";
import { useSettingsStore } from "@/stores";

interface AiPreferencesOptInProps {
  onNotice: (message: string) => void;
  onError: (error: DisplayError | null) => void;
}

export function AiPreferencesOptIn({ onNotice, onError }: AiPreferencesOptInProps) {
  const { t } = useTranslation();
  const enabled = useSettingsStore((s) => s.settings.mcp.ai_direct_preferences === true);
  const patchSettings = useSettingsStore((s) => s.patchSettings);
  const [confirming, setConfirming] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [typed, setTyped] = useState("");
  const [saving, setSaving] = useState(false);
  const confirmWord = t("connectors.aiPrefs.confirmWord");
  const canEnable =
    accepted && typed.trim().toUpperCase() === confirmWord.toUpperCase() && !saving;

  const save = async (next: boolean) => {
    setSaving(true);
    onError(null);
    try {
      const latestMcp = useSettingsStore.getState().settings.mcp;
      await patchSettings({ mcp: { ...latestMcp, ai_direct_preferences: next } });
      const storeErr = useSettingsStore.getState().error;
      if (storeErr) {
        onError(storeErr);
        return;
      }
      onNotice(t(next ? "connectors.aiPrefs.enabledNotice" : "connectors.aiPrefs.disabledNotice"));
      setConfirming(false);
      setAccepted(false);
      setTyped("");
    } catch (err: unknown) {
      onError(toDisplayError(err, t, "update_settings"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className={`mt-4 rounded-[2px] border p-4 transition-colors duration-300 ${
        enabled ? "border-cinnabar-rule bg-cinnabar-wash/40" : "border-rule bg-void/50"
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold text-bone">
            {enabled ? (
              <ShieldAlert size={14} className="text-cinnabar" aria-hidden />
            ) : (
              <ShieldCheck size={14} className="text-verdigris" aria-hidden />
            )}
            {t("connectors.aiPrefs.title")}
          </h3>
          <p className="mt-1 text-[11px] leading-relaxed text-bone-muted">
            {t(enabled ? "connectors.aiPrefs.stateOn" : "connectors.aiPrefs.stateOff")}
          </p>
        </div>
        {enabled ? (
          <button
            type="button"
            disabled={saving}
            onClick={() => void save(false)}
            className="inline-flex items-center gap-1.5 rounded-[2px] border border-rule-strong bg-surface px-3 py-1.5 font-mono text-[11px] text-bone hover:border-cobalt-ink/60 disabled:opacity-50 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
          >
            {saving && <Loader2 size={12} className="animate-spin" aria-hidden />}
            {t("connectors.aiPrefs.turnOff")}
          </button>
        ) : (
          !confirming && (
            <button
              type="button"
              onClick={() => setConfirming(true)}
              className="rounded-[2px] border border-cinnabar-rule px-3 py-1.5 font-mono text-[11px] text-cinnabar transition-colors hover:bg-cinnabar-wash focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
            >
              {t("connectors.aiPrefs.allow")}
            </button>
          )
        )}
      </div>

      {!enabled && confirming && (
        <div className="cobalt-panel-enter-up mt-4 space-y-3 rounded-[2px] border border-cinnabar bg-cinnabar-wash/50 p-4 text-xs leading-relaxed text-bone">
          <div className="flex items-start gap-2 font-semibold text-cinnabar">
            <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
            <span>{t("connectors.aiPrefs.warningTitle")}</span>
          </div>
          <p>{t("connectors.aiPrefs.warningWhat")}</p>
          <div>
            <p className="mb-1 font-medium">{t("connectors.aiPrefs.consequencesTitle")}</p>
            <ul className="list-disc space-y-0.5 pl-5 text-bone-muted">
              <li>{t("connectors.aiPrefs.consequence1")}</li>
              <li>{t("connectors.aiPrefs.consequence2")}</li>
              <li>{t("connectors.aiPrefs.consequence3")}</li>
              <li>{t("connectors.aiPrefs.consequence4")}</li>
            </ul>
          </div>
          <p className="font-medium">{t("connectors.aiPrefs.yourJob")}</p>
          <p className="rounded-[2px] border border-cinnabar-rule bg-void/70 p-2.5 text-bone-muted">
            {t("connectors.aiPrefs.disclaimer")}
          </p>

          <label className="flex cursor-pointer items-start gap-2">
            <input
              type="checkbox"
              checked={accepted}
              onChange={(e) => setAccepted(e.target.checked)}
              className="mt-0.5 accent-[var(--cobalt-cinnabar,#ef4444)]"
            />
            <span>{t("connectors.aiPrefs.acceptLabel")}</span>
          </label>

          <label className="block">
            <span className="mb-1 block">
              {t("connectors.aiPrefs.typeToConfirm", { word: confirmWord })}
            </span>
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
              disabled={!canEnable}
              onClick={() => void save(true)}
              className="inline-flex items-center gap-1.5 rounded-[2px] border border-cinnabar bg-cinnabar px-3 py-1.5 font-mono text-[11px] font-semibold text-on-accent hover:opacity-90 disabled:opacity-40 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
            >
              {saving && <Loader2 size={12} className="animate-spin" aria-hidden />}
              {t("connectors.aiPrefs.enableButton")}
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirming(false);
                setAccepted(false);
                setTyped("");
              }}
              className="rounded-[2px] border border-rule px-3 py-1.5 font-mono text-[11px] text-bone-muted hover:text-bone focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
            >
              {t("connectors.aiPrefs.cancel")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
