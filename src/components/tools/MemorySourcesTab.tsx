/**
 * Limpiar cerebro → Por origen (contract v1.27.0): what each AI or tool saved, and a way to
 * delete all of it at once (e.g. test data). Two-step confirmation, restore point first.
 */
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Loader2, Trash2 } from "lucide-react";
import { ErrorAlert, Skeleton } from "@/components/ui";
import { backendCall } from "@/lib/backend";
import { formatAiClientName, formatCount } from "@/lib/format";
import { toDisplayError } from "@/lib/friendlyError";
import type { DeleteSourceReport, MemorySource } from "@/types/contracts";

function sourceKey(s: MemorySource): string {
  return s.source_client ?? "\u0000unknown";
}

export function MemorySourcesTab() {
  const { t, i18n } = useTranslation();
  const lang = i18n.resolvedLanguage ?? i18n.language;
  const [sources, setSources] = useState<MemorySource[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [done, setDone] = useState<{ label: string; report: DeleteSourceReport } | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setSources(await backendCall("list_memory_sources", {}));
    } catch (err) {
      setError(err);
      setSources([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const label = (s: MemorySource) =>
    s.source_client ? formatAiClientName(s.source_client) : t("cleanBrain.sources.unknown");

  const remove = async (s: MemorySource) => {
    const key = sourceKey(s);
    setDeleting(key);
    setConfirming(null);
    try {
      const report = await backendCall("delete_memory_source", { source_client: s.source_client });
      setDone({ label: label(s), report });
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setDeleting(null);
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-xs leading-relaxed text-bone-muted">{t("cleanBrain.sources.explain")}</p>

      {done && (
        <div className="flex items-start gap-1.5 rounded-[2px] border border-verdigris-rule bg-verdigris-wash px-3 py-2 text-[11px] text-verdigris">
          <Check size={12} className="mt-0.5 shrink-0" aria-hidden />
          <span>
            {t("cleanBrain.sources.deleted", {
              source: done.label,
              memories: formatCount(done.report.memories_deleted, lang),
              documents: formatCount(done.report.documents_deleted, lang),
            })}
          </span>
        </div>
      )}

      {error !== null && (
        <ErrorAlert error={toDisplayError(error, t, "delete_memory_source")} compact onDismiss={() => setError(null)} />
      )}

      {sources === null ? (
        <div className="space-y-2" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </div>
      ) : sources.length === 0 ? (
        <p className="rounded-[2px] border border-rule bg-void p-6 text-center text-xs text-bone-muted">
          {t("cleanBrain.sources.empty")}
        </p>
      ) : (
        <ul className="space-y-2">
          {sources.map((s) => {
            const key = sourceKey(s);
            const asking = confirming === key;
            const busy = deleting === key;
            return (
              <li key={key} className="rounded-[2px] border border-rule bg-void p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-bone">{label(s)}</div>
                    <div className="mt-0.5 font-mono text-[11px] text-bone-subtle">
                      {t("cleanBrain.sources.counts", {
                        memories: formatCount(s.memories, lang),
                        documents: formatCount(s.documents, lang),
                      })}
                      {s.last_at &&
                        ` · ${t("cleanBrain.sources.last", {
                          date: new Date(s.last_at).toLocaleDateString(lang, { day: "numeric", month: "short", year: "numeric" }),
                        })}`}
                    </div>
                  </div>
                  {!asking && (
                    <button
                      type="button"
                      disabled={busy || deleting !== null}
                      onClick={() => setConfirming(key)}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-[2px] border border-rule px-2.5 py-1 font-mono text-[11px] text-bone-muted transition-colors hover:border-cinnabar-rule hover:text-cinnabar disabled:opacity-50 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
                    >
                      {busy ? <Loader2 size={12} className="animate-spin" aria-hidden /> : <Trash2 size={12} aria-hidden />}
                      {t("cleanBrain.sources.delete")}
                    </button>
                  )}
                </div>
                {asking && (
                  <div className="mt-2.5 rounded-[2px] border border-cinnabar-rule bg-cinnabar-wash p-2.5 text-[11px] leading-relaxed text-bone">
                    <p>
                      {t("cleanBrain.sources.confirm", {
                        source: label(s),
                        memories: formatCount(s.memories, lang),
                        documents: formatCount(s.documents, lang),
                      })}
                    </p>
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        onClick={() => void remove(s)}
                        className="rounded-[2px] border border-cinnabar-rule bg-cinnabar px-2.5 py-1 font-mono text-[11px] font-semibold text-on-accent hover:opacity-90 focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
                      >
                        {t("cleanBrain.sources.confirmDelete")}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirming(null)}
                        className="rounded-[2px] border border-rule px-2.5 py-1 font-mono text-[11px] text-bone-muted hover:text-bone focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
                      >
                        {t("cleanBrain.sources.cancel")}
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
