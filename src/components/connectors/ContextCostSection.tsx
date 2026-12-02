import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowUpRight,
  Folder,
  Gauge,
  Globe,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { backendCall } from "@/lib/backend";
import { formatAiClientName, formatCount } from "@/lib/format";
import { toDisplayError, type DisplayError } from "@/lib/friendlyError";
import { staggerStyle } from "@/lib/motion";
import { useSettingsStore, useUiStore } from "@/stores";
import { ErrorAlert, Skeleton } from "@/components/ui";
import { AI_CLIENTS, type ClientContextCost, type ContextCost } from "@/types/contracts";

interface ContextCostSectionProps {
  sectionNumber?: string;
  refreshSignal: number;
}

const CLIENT_ORDER = new Map<string, number>(
  AI_CLIENTS.map((client, idx) => [client, idx]),
);

export function ContextCostSection({
  sectionNumber = "04",
  refreshSignal,
}: ContextCostSectionProps) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language ?? "es";

  const optionalTools = useSettingsStore((s) => s.settings.mcp.optional_tools);
  const clientPermissions = useSettingsStore((s) => s.settings.mcp.client_permissions);
  const docstringOverrides = useSettingsStore((s) => s.settings.mcp.tool_docstring_overrides);
  const sessionContext = useSettingsStore((s) => s.settings.capture.session_context);
  const openConnectorsSection = useUiStore((s) => s.openConnectorsSection);

  const [cost, setCost] = useState<ContextCost | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<DisplayError | null>(null);
  const requestSeqRef = useRef(0);

  const settingsSignature = useMemo(
    () =>
      JSON.stringify({
        optionalTools,
        clientPermissions,
        docstringOverrides,
        sessionContext,
      }),
    [optionalTools, clientPermissions, docstringOverrides, sessionContext],
  );

  const loadContextCost = useCallback(async () => {
    const reqId = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const data = await backendCall("get_context_cost");
      if (requestSeqRef.current !== reqId) return;
      setCost(data);
    } catch (err: unknown) {
      if (requestSeqRef.current !== reqId) return;
      setError(toDisplayError(err, t, "get_context_cost"));
    } finally {
      if (requestSeqRef.current === reqId) {
        setLoading(false);
      }
    }
  }, [t]);

  useEffect(() => {
    void loadContextCost();
  }, [loadContextCost, refreshSignal, settingsSignature]);

  const orderedClients = useMemo<ClientContextCost[]>(() => {
    if (!cost) return [];
    return [...cost.clients].sort((a, b) => {
      const aIdx = CLIENT_ORDER.get(a.client) ?? Number.MAX_SAFE_INTEGER;
      const bIdx = CLIENT_ORDER.get(b.client) ?? Number.MAX_SAFE_INTEGER;
      if (aIdx !== bIdx) return aIdx - bIdx;
      return formatAiClientName(a.client).localeCompare(formatAiClientName(b.client));
    });
  }, [cost]);

  const projectDisplay =
    cost?.project_name && cost.project_name.trim().length > 0
      ? cost.project_name
      : t("connectors.contextCost.globalProject");
  const isGlobal = !(cost?.project_name && cost.project_name.trim().length > 0);

  return (
    <section className="rounded-[2px] border border-rule bg-surface p-5">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-rule pb-4">
        <div className="max-w-3xl">
          <h2 className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-bone">
            <Gauge size={13} className="text-cobalt-ink" aria-hidden />
            {sectionNumber} — {t("connectors.contextCost.title")}
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-bone-muted">
            {t("connectors.contextCost.explanation")}{" "}
            <button
              type="button"
              onClick={() => openConnectorsSection("ai_tools")}
              className="inline-flex items-center gap-0.5 font-medium text-cobalt-ink hover:underline"
            >
              <span>{t("connectors.contextCost.toolsLink")}</span>
              <ArrowUpRight size={12} aria-hidden />
            </button>
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {loading && cost !== null && (
            <Loader2 size={12} className="animate-spin text-cobalt-ink" aria-hidden />
          )}
          {cost && (
            <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-rule-strong bg-void px-2.5 py-1 font-mono text-[10px] text-bone-muted">
              {isGlobal ? (
                <Globe size={11} className="shrink-0 text-cobalt-ink" aria-hidden />
              ) : (
                <Folder size={11} className="shrink-0 text-cobalt-ink" aria-hidden />
              )}
              <span className="text-bone-subtle">{t("connectors.contextCost.projectLabel")}:</span>
              <span className="font-medium text-bone">{projectDisplay}</span>
            </span>
          )}
        </div>
      </div>

      {error && (
        <div className="mt-4 space-y-2.5">
          <ErrorAlert error={error} />
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadContextCost()}
            className="inline-flex items-center gap-1.5 rounded-[2px] border border-rule-strong bg-void px-3 py-1 font-mono text-[11px] text-bone-muted hover:border-cobalt-ink/60 hover:text-bone disabled:opacity-45"
          >
            <RefreshCw size={11} className={loading ? "animate-spin" : ""} aria-hidden />
            {t("connectors.contextCost.retry")}
          </button>
        </div>
      )}

      {loading && !cost && !error ? (
        <div
          className="cobalt-view-fade mt-4 space-y-2"
          aria-busy="true"
          aria-label={t("connectors.contextCost.loading")}
        >
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="flex items-center justify-between gap-4 rounded-[2px] border border-rule bg-void px-3.5 py-3"
            >
              <Skeleton className="h-3.5 w-32" />
              <div className="flex items-center gap-6">
                <Skeleton className="h-3.5 w-20" />
                <Skeleton className="h-3.5 w-20" />
                <Skeleton className="h-3.5 w-16" />
              </div>
            </div>
          ))}
        </div>
      ) : cost ? (
        <div className="cobalt-view-enter mt-4 space-y-3">
          {orderedClients.length === 0 ? (
            <p className="rounded-[2px] border border-rule bg-void px-3.5 py-3 text-xs text-bone-subtle">
              {t("connectors.contextCost.empty")}
            </p>
          ) : (
            <div className="overflow-hidden rounded-[2px] border border-rule bg-void">
              {/* Column header (desktop / tablet) */}
              <div className="hidden grid-cols-[minmax(0,1.35fr)_minmax(0,1.05fr)_minmax(0,1.05fr)_minmax(0,0.8fr)] items-end gap-3 border-b border-rule bg-surface-2/60 px-4 py-2.5 sm:grid">
                <div className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-bone-subtle">
                  {t("connectors.contextCost.columns.client")}
                </div>
                <div className="text-right">
                  <div className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-bone-subtle">
                    {t("connectors.contextCost.columns.tools")}
                  </div>
                  <div className="mt-0.5 text-[10px] text-bone-subtle/85">
                    {t("connectors.contextCost.columns.toolsHint")}
                  </div>
                </div>
                <div className="text-right">
                  <div className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-bone-subtle">
                    {t("connectors.contextCost.columns.sessionStart")}
                  </div>
                  <div className="mt-0.5 text-[10px] text-bone-subtle/85">
                    {t("connectors.contextCost.columns.sessionStartHint")}
                  </div>
                </div>
                <div className="text-right font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-bone-subtle">
                  {t("connectors.contextCost.columns.total")}
                </div>
              </div>

              <div className="divide-y divide-rule">
                {orderedClients.map((row, idx) => {
                  const clientLabel = formatAiClientName(row.client);
                  const hasSessionStart = row.session_start_tokens > 0;

                  return (
                    <div
                      key={row.client}
                      style={staggerStyle(idx, 20, 8)}
                      className="cobalt-stagger-item grid grid-cols-1 gap-2 px-4 py-3 sm:grid-cols-[minmax(0,1.35fr)_minmax(0,1.05fr)_minmax(0,1.05fr)_minmax(0,0.8fr)] sm:items-center sm:gap-3"
                    >
                      {/* AI Client name */}
                      <div className="min-w-0">
                        <span className="text-xs font-semibold text-bone">{clientLabel}</span>
                      </div>

                      {/* Tool schema tokens */}
                      <div className="flex items-baseline justify-between gap-2 sm:block sm:text-right">
                        <span className="text-[11px] text-bone-subtle sm:hidden">
                          {t("connectors.contextCost.columns.tools")}
                        </span>
                        <span className="font-mono text-xs tabular-nums text-bone-muted">
                          {t("connectors.contextCost.tokensUnit", {
                            count: formatCount(row.tool_schema_tokens, language),
                          })}
                        </span>
                      </div>

                      {/* SessionStart context tokens */}
                      <div className="flex items-baseline justify-between gap-2 sm:block sm:text-right">
                        <span className="text-[11px] text-bone-subtle sm:hidden">
                          {t("connectors.contextCost.columns.sessionStart")}
                        </span>
                        {hasSessionStart ? (
                          <span className="font-mono text-xs tabular-nums text-cobalt-ink">
                            {t("connectors.contextCost.tokensUnit", {
                              count: formatCount(row.session_start_tokens, language),
                            })}
                          </span>
                        ) : (
                          <span className="inline-block rounded-[2px] border border-rule bg-surface px-2 py-0.5 font-mono text-[10px] text-bone-subtle">
                            {t("connectors.contextCost.noInjection")}
                          </span>
                        )}
                      </div>

                      {/* Total tokens */}
                      <div className="flex items-baseline justify-between gap-2 border-t border-rule/60 pt-1.5 sm:block sm:border-t-0 sm:pt-0 sm:text-right">
                        <span className="text-[11px] font-medium text-bone-muted sm:hidden">
                          {t("connectors.contextCost.columns.total")}
                        </span>
                        <span className="font-mono text-xs font-semibold tabular-nums text-bone">
                          {t("connectors.contextCost.tokensUnit", {
                            count: formatCount(row.total_tokens, language),
                          })}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <p className="text-[11px] leading-relaxed text-bone-subtle">
            {t("connectors.contextCost.footnote")}
          </p>
        </div>
      ) : null}
    </section>
  );
}
