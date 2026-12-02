/** Ajustes → Acerca de: update check switch and "Buscar ahora" (contract v1.26.0). */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, RefreshCw } from "lucide-react";
import { Toggle } from "@/components/ui";
import { UPDATE_NOTICE_EVENT } from "@/components/shell/UpdateNotice";
import { backendCall } from "@/lib/backend";
import { useSettingsStore } from "@/stores";

export function UpdatesRow() {
  const { t } = useTranslation();
  const settings = useSettingsStore((s) => s.settings);
  const patchSettings = useSettingsStore((s) => s.patchSettings);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const enabled = settings?.updates?.check_on_start ?? true;

  const checkNow = async () => {
    setChecking(true);
    setResult(null);
    try {
      const info = await backendCall("check_for_update", {});
      if (info.newer && info.latest) {
        window.dispatchEvent(new CustomEvent(UPDATE_NOTICE_EVENT, { detail: info }));
        setResult(t("updates.available", { version: info.latest }));
      } else if (info.latest) {
        setResult(t("updates.upToDate"));
      } else {
        setResult(t("updates.nonePublished"));
      }
    } catch {
      setResult(t("updates.offline"));
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-bone-muted">{t("updates.checkOnStart")}</div>
          <p className="mt-0.5 font-sans text-[11px] text-bone-subtle">{t("updates.privacy")}</p>
        </div>
        <Toggle
          checked={enabled}
          ariaLabel={t("updates.checkOnStart")}
          onChange={(value) => {
            if (!settings) return;
            void patchSettings({ updates: { ...settings.updates, check_on_start: value } });
          }}
        />
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void checkNow()}
          disabled={checking}
          className="inline-flex items-center gap-1.5 rounded-[2px] border border-rule px-2.5 py-1 text-[11px] text-bone-muted transition-colors hover:border-rule-strong hover:text-bone disabled:opacity-60 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
        >
          {checking ? <Loader2 size={12} className="animate-spin" aria-hidden /> : <RefreshCw size={12} aria-hidden />}
          {t("updates.checkNow")}
        </button>
        {result && <span className="text-[11px] text-bone-subtle">{result}</span>}
      </div>
    </div>
  );
}
