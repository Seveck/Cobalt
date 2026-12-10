/**
 * "Espacio en disco": what Cobalt's data folder holds, by part, and the installed embedding
 * models that are not in use, each removable in one click (its old vector index goes too).
 */
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { HardDrive, Loader2, Trash2 } from "lucide-react";
import { backendCall } from "@/lib/backend";
import { formatBytes } from "@/lib/format";
import { toDisplayError, type DisplayError } from "@/lib/friendlyError";
import { useHardwareStore } from "@/stores";
import { ErrorAlert } from "@/components/ui";
import type { StorageUsage } from "@/types/contracts";

const PARTS = [
  { key: "database_bytes", label: "settings.storage.database", color: "bg-cobalt" },
  { key: "snapshots_bytes", label: "settings.storage.snapshots", color: "bg-ochre" },
  { key: "models_bytes", label: "settings.storage.models", color: "bg-bone-muted" },
  { key: "indexes_bytes", label: "settings.storage.indexes", color: "bg-cobalt-ink" },
  { key: "other_bytes", label: "settings.storage.other", color: "bg-rule-strong" },
] as const;

export function StorageSettingsSection({ index }: { index: string }) {
  const { t } = useTranslation();
  const removeEngineArtifacts = useHardwareStore((s) => s.removeEngineArtifacts);
  const [usage, setUsage] = useState<StorageUsage | null>(null);
  const [error, setError] = useState<DisplayError | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setUsage(await backendCall("get_storage_usage"));
      setError(null);
    } catch (err: unknown) {
      setError(toDisplayError(err, t, "get_storage_usage"));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const remove = async (modelId: string, name: string) => {
    setRemoving(modelId);
    setNotice(null);
    const freed = await removeEngineArtifacts(null, modelId);
    setRemoving(null);
    if (freed !== null) {
      setNotice(t("settings.storage.removed", { name, size: formatBytes(freed) }));
    }
    await load();
  };

  return (
    <section className="rounded-[2px] border border-rule bg-surface">
      <div className="border-b border-rule px-5 py-3">
        <h2 className="flex items-center gap-2 font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-bone-subtle">
          <HardDrive size={13} className="text-cobalt-ink" aria-hidden />
          {index} — {t("settings.storage.title")}
        </h2>
        <p className="mt-1 text-xs text-bone-muted">{t("settings.storage.subtitle")}</p>
      </div>

      <div className="space-y-4 p-5">
        <ErrorAlert error={error} compact />
        {!usage && !error && (
          <p className="flex items-center gap-2 text-xs text-bone-muted">
            <Loader2 size={12} className="animate-spin" aria-hidden />
            {t("settings.storage.measuring")}
          </p>
        )}

        {usage && (
          <>
            <div className="space-y-2">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-xs text-bone-muted">{t("settings.storage.total")}</span>
                <span className="font-mono text-sm font-semibold text-bone">
                  {formatBytes(usage.total_bytes)}
                </span>
              </div>
              <div
                className="flex h-2 w-full overflow-hidden rounded-[2px] bg-void"
                role="img"
                aria-label={t("settings.storage.total")}
              >
                {PARTS.map((part) =>
                  usage[part.key] > 0 ? (
                    <div
                      key={part.key}
                      className={`${part.color} h-full transition-[width] duration-500 ease-out`}
                      style={{ width: `${(usage[part.key] / Math.max(1, usage.total_bytes)) * 100}%` }}
                    />
                  ) : null,
                )}
              </div>
              <ul className="grid grid-cols-1 gap-x-6 gap-y-1 font-mono text-[11px] sm:grid-cols-2">
                {PARTS.map((part) => (
                  <li key={part.key} className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-bone-muted">
                      <span className={`h-2 w-2 rounded-[1px] ${part.color}`} aria-hidden />
                      {part.key === "snapshots_bytes"
                        ? t(part.label, { count: usage.snapshot_count })
                        : t(part.label)}
                    </span>
                    <span className="text-bone">{formatBytes(usage[part.key])}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-2 border-t border-rule pt-4">
              <h3 className="text-xs font-semibold text-bone">{t("settings.storage.unusedTitle")}</h3>
              {usage.unused_models.length === 0 ? (
                <p className="text-xs text-bone-muted">{t("settings.storage.noUnused")}</p>
              ) : (
                <>
                  <p className="text-xs text-bone-muted">{t("settings.storage.unusedHint")}</p>
                  <ul className="space-y-1.5">
                    {usage.unused_models.map((model) => (
                      <li
                        key={model.model_id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-rule bg-void px-3 py-2"
                      >
                        <span className="text-xs text-bone">
                          {model.display_name}{" "}
                          <span className="font-mono text-[11px] text-bone-subtle">
                            · {formatBytes(model.bytes)}
                          </span>
                        </span>
                        <button
                          type="button"
                          disabled={removing !== null}
                          onClick={() => void remove(model.model_id, model.display_name)}
                          className="inline-flex items-center gap-1.5 rounded-[2px] border border-cinnabar-rule bg-cinnabar-wash px-2.5 py-1 font-mono text-[11px] font-semibold text-cinnabar transition-colors hover:bg-cinnabar/15 focus-visible:ring-1 focus-visible:ring-cinnabar focus-visible:outline-none disabled:opacity-45"
                        >
                          {removing === model.model_id ? (
                            <Loader2 size={11} className="animate-spin" aria-hidden />
                          ) : (
                            <Trash2 size={11} aria-hidden />
                          )}
                          {t("settings.storage.remove")}
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {notice && (
                <p role="status" className="text-xs text-bone-muted">
                  {notice}
                </p>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
