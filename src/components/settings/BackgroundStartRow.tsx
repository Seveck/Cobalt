/** Ajustes → General: may AIs start Cobalt in the background when it is closed (v1.33.0). */
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Toggle } from "@/components/ui";
import { useSettingsStore } from "@/stores";

export function BackgroundStartRow({ onSaved }: { onSaved: () => void }) {
  const { t } = useTranslation();
  const labelId = useId();
  const settings = useSettingsStore((s) => s.settings);
  const patchSettings = useSettingsStore((s) => s.patchSettings);
  const allowed = settings?.mcp?.allow_background_start ?? true;

  return (
    <div className="flex flex-wrap items-center justify-between gap-4 py-4">
      <div className="max-w-xl">
        <div id={labelId} className="text-sm font-medium text-bone">
          {t("settings.backgroundStart.title")}
        </div>
        <div className="mt-0.5 text-xs leading-relaxed text-bone-muted">
          {t(allowed ? "settings.backgroundStart.on" : "settings.backgroundStart.off")}
        </div>
      </div>
      <Toggle
        checked={allowed}
        ariaLabelledBy={labelId}
        onChange={(checked) => {
          if (!settings) return;
          void patchSettings({ mcp: { ...settings.mcp, allow_background_start: checked } }).then(
            onSaved,
          );
        }}
      />
    </div>
  );
}
