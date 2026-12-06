import { memo, useEffect, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Activity, AlertTriangle, ChevronDown, ChevronUp, Crosshair, Search, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { focusNodes } from "@/lib/focusNodes";
import { formatAiClientName, formatTokenCount } from "@/lib/format";
import { hexToRgba, resolveOperationPulseColor, toLuminousPulseHex } from "@/lib/pulseColors";
import { usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";
import {
  DEFAULT_PULSE_DURATION_MS,
  MAX_RECENT_ACTIVITIES,
  useMemoryStore,
  useSynapticStore,
  useThemeStore,
} from "@/stores";
import { OutdatedHitBanner } from "@/components/ui";
import type { McpActivity, Uuid } from "@/types/contracts";

const MAX_PREVIEW_MATCHES = 3;

function extractMemoryHeadline(preview: string): string {
  const lines = preview.split(/\r?\n/);
  for (const rawLine of lines) {
    const cleaned = rawLine
      .trim()
      .replace(/^#{1,6}\s+/, "")
      .replace(/^[-*•]\s+/, "")
      .trim();
    if (cleaned.length > 0) {
      return cleaned;
    }
  }
  return preview.trim();
}

/** How long the card stays after the latest activity. */
const AUTO_HIDE_MS = 5_000;
const FADE_OUT_MS = 300;

export const SynapticHud = memo(function SynapticHud() {
  const { t, i18n } = useTranslation();
  const prefersReducedMotion = usePrefersReducedMotion();

  const {
    latestActivity,
    recentFeed,
    activityEpoch,
    hudVisible,
    hudExpanded,
    dismissHud,
    toggleHudExpanded,
    pulseNodes,
  } = useSynapticStore(
    useShallow((s) => ({
      latestActivity: s.latestActivity,
      recentFeed: s.recentFeed,
      activityEpoch: s.activityEpoch,
      hudVisible: s.hudVisible,
      hudExpanded: s.hudExpanded,
      dismissHud: s.dismissHud,
      toggleHudExpanded: s.toggleHudExpanded,
      pulseNodes: s.pulseNodes,
    })),
  );

  const palette = useThemeStore((s) => s.manifest.palette);
  const { nodeById, selectedNodeId } = useMemoryStore(
    useShallow((s) => ({
      nodeById: s.nodeById,
      selectedNodeId: s.selectedNodeId,
    })),
  );

  // The card hides itself AUTO_HIDE_MS after the latest activity (eased fade), unless the user is
  // reading it: pointer over the card or the history open.
  const [hovered, setHovered] = useState(false);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    setLeaving(false);
    if (!hudVisible || hudExpanded || hovered) return;
    let fade: number | undefined;
    const hide = window.setTimeout(() => {
      if (prefersReducedMotion) {
        dismissHud();
        return;
      }
      setLeaving(true);
      fade = window.setTimeout(dismissHud, FADE_OUT_MS);
    }, AUTO_HIDE_MS);
    return () => {
      window.clearTimeout(hide);
      window.clearTimeout(fade);
    };
  }, [activityEpoch, hudVisible, hudExpanded, hovered, prefersReducedMotion, dismissHud]);

  useEffect(() => {
    if (!hudExpanded) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        toggleHudExpanded();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hudExpanded, toggleHudExpanded]);

  if (!hudVisible || !latestActivity) {
    return null;
  }

  const opColor = resolveOperationPulseColor(latestActivity.operation, palette);
  const luminousColor = toLuminousPulseHex(opColor, 0.42);
  const matchedNodes = latestActivity.matched_nodes;
  const previewMatches = matchedNodes.slice(0, MAX_PREVIEW_MATCHES);
  const remainingMatchedCount = Math.max(0, matchedNodes.length - MAX_PREVIEW_MATCHES);

  const handleSelectAndFocusNode = (memoryId: Uuid, colorHex: string) => {
    const res = focusNodes([memoryId], {
      mode: "focus",
      navigate: false,
      select: true,
      colorHex,
    });
    if (res.visibleIds.length > 0) {
      pulseNodes(res.visibleIds, colorHex, DEFAULT_PULSE_DURATION_MS, 0.95);
    }
  };

  const handleFocusActivityNodes = (activity: McpActivity) => {
    const ids = activity.matched_nodes.map((m) => m.memory_id);
    if (ids.length === 0) return;
    const color = resolveOperationPulseColor(activity.operation, palette);
    const res = focusNodes(ids, {
      mode: "focus",
      navigate: false,
      select: false,
      colorHex: color,
    });
    if (res.visibleIds.length > 0) {
      pulseNodes(res.visibleIds, color, DEFAULT_PULSE_DURATION_MS, 0.95);
    }
  };

  const cardGlowVars = {
    "--synaptic-glow": luminousColor,
    "--synaptic-glow-soft": hexToRgba(luminousColor, 0.48),
  } as CSSProperties;

  return (
    <div
      key={activityEpoch}
      style={cardGlowVars}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      className={`${
        // The enter animation pins opacity (fill "both"): drop it so the fade-out can run.
        prefersReducedMotion || leaving ? "" : "cobalt-synaptic-card-enter"
      } ${
        leaving ? "translate-y-1 opacity-0" : "translate-y-0 opacity-100"
      } transition-[opacity,translate] duration-300 ease-out pointer-events-auto w-[26rem] max-w-[min(92vw,28rem)] overflow-hidden rounded-[2px] border border-rule-strong bg-surface/98 shadow-[0_14px_36px_rgba(0,0,0,0.78)]`}
      role="status"
      aria-live="polite"
    >
      {/* Luminous top accent strip */}
      <div
        className="h-[2.5px] w-full"
        style={{
          background: `linear-gradient(90deg, ${luminousColor}, ${hexToRgba(luminousColor, 0.25)})`,
        }}
        aria-hidden
      />

      {/* Header: operation pill + client + history toggle + close */}
      <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`h-2.5 w-2.5 shrink-0 rounded-full ${
              prefersReducedMotion ? "" : "animate-pulse"
            }`}
            style={{
              backgroundColor: luminousColor,
              boxShadow: `0 0 10px ${luminousColor}`,
            }}
            aria-hidden
          />
          <Activity size={14} className="shrink-0 text-bone-muted" aria-hidden />
          <span
            className="shrink-0 rounded-[2px] px-2 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-[0.06em]"
            style={{
              backgroundColor: hexToRgba(luminousColor, 0.18),
              color: luminousColor,
              border: `1px solid ${hexToRgba(luminousColor, 0.55)}`,
            }}
          >
            {t(`synaptic.ops.${latestActivity.operation}`)}
          </span>
          <span className="truncate font-mono text-[13px] font-semibold text-bone">
            {formatAiClientName(latestActivity.client_name)}
          </span>
          {latestActivity.is_replay && (
            <span className="shrink-0 rounded-[2px] border border-ochre-rule bg-ochre-wash px-1.5 py-0.5 font-mono text-[10px] uppercase text-ochre">
              {t("synaptic.replay")}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {recentFeed.length > 1 && (
            <button
              type="button"
              onClick={toggleHudExpanded}
              aria-expanded={hudExpanded}
              aria-label={t("synaptic.toggleFeed")}
              title={t("synaptic.toggleFeed")}
              className="inline-flex items-center gap-1 rounded-[2px] border border-rule bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-bone-muted transition-colors hover:border-rule-strong hover:text-bone"
            >
              <span>{Math.min(recentFeed.length, MAX_RECENT_ACTIVITIES)}</span>
              {hudExpanded ? (
                <ChevronDown size={12} aria-hidden />
              ) : (
                <ChevronUp size={12} aria-hidden />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={dismissHud}
            aria-label={t("common.close")}
            className="rounded-[2px] p-1 text-bone-subtle transition-colors hover:bg-surface-2 hover:text-bone"
          >
            <X size={13} aria-hidden />
          </button>
        </div>
      </div>

      {/* Query & first 3 matched memories */}
      <div className="border-t border-rule px-3.5 py-2.5">
        {latestActivity.query_text && (
          <div
            className="flex items-start gap-2 text-[13px] font-medium leading-snug text-bone"
            title={latestActivity.query_text}
          >
            <Search size={13} className="mt-0.5 shrink-0 text-bone-subtle" aria-hidden />
            <p className="line-clamp-2 min-w-0 flex-1">{latestActivity.query_text}</p>
          </div>
        )}

        {previewMatches.length > 0 && (
          <div className={latestActivity.query_text ? "mt-2.5" : ""}>
            <div className="mb-1 flex items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-[0.08em] text-bone-subtle">
              <span>{t("synaptic.matchedMemoriesLabel")}</span>
              {remainingMatchedCount > 0 && (
                <button
                  type="button"
                  onClick={() => handleFocusActivityNodes(latestActivity)}
                  title={t("synaptic.focusAllHint")}
                  className="text-cobalt-ink hover:underline"
                >
                  {t("synaptic.moreMatched", { count: remainingMatchedCount })}
                </button>
              )}
            </div>

            <div className="flex flex-col gap-1">
              {previewMatches.map((matched) => {
                const node = nodeById.get(matched.memory_id);
                const headline = node
                  ? extractMemoryHeadline(node.preview)
                  : t("synaptic.loadingMemory", { id: matched.memory_id.slice(0, 8) });
                const isSelected = selectedNodeId === matched.memory_id;
                const similarityPct =
                  Number.isFinite(matched.similarity_score) && matched.similarity_score > 0
                    ? Math.round(matched.similarity_score * 100)
                    : null;
                const outrankedById = matched.outranked_by ?? null;
                const winnerNode = outrankedById ? nodeById.get(outrankedById) : undefined;
                const winnerPreview = winnerNode
                  ? extractMemoryHeadline(winnerNode.preview)
                  : null;

                return (
                  <div
                    key={matched.memory_id}
                    className={`rounded-[2px] border px-2 py-1.5 transition-colors ${
                      isSelected
                        ? "border-cobalt-rule bg-cobalt-wash/80 text-bone"
                        : outrankedById
                          ? "border-ochre-rule/75 bg-void/65 text-bone-muted hover:border-ochre"
                          : "border-rule bg-void/60 text-bone-muted hover:border-rule-strong hover:bg-surface-2 hover:text-bone"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectAndFocusNode(matched.memory_id, opColor)}
                      title={`${headline}\n${t("synaptic.focusNodeHint")}`}
                      className="group flex w-full items-center justify-between gap-2 text-left"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{
                            backgroundColor: luminousColor,
                            boxShadow: `0 0 6px ${hexToRgba(luminousColor, 0.7)}`,
                          }}
                          aria-hidden
                        />
                        <span className="truncate text-xs leading-snug text-bone">
                          {headline}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] tabular-nums text-bone-subtle">
                        {similarityPct !== null && <span>{similarityPct}%</span>}
                        <Crosshair
                          size={11}
                          className="text-bone-subtle transition-colors group-hover:text-cobalt-ink"
                          aria-hidden
                        />
                      </div>
                    </button>

                    {outrankedById && (
                      <OutdatedHitBanner
                        compact
                        badgeLabel={t("synaptic.possiblyOutdated")}
                        tooltip={t("synaptic.possiblyOutdatedTooltip")}
                        outrankedById={outrankedById}
                        winnerPreview={winnerPreview}
                        onOpenWinner={(winnerId) => handleSelectAndFocusNode(winnerId, opColor)}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Metrics row */}
        <div className="mt-2.5 flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums text-bone-subtle">
          <button
            type="button"
            disabled={matchedNodes.length === 0}
            onClick={() => handleFocusActivityNodes(latestActivity)}
            title={matchedNodes.length > 0 ? t("synaptic.focusAllHint") : undefined}
            className={
              matchedNodes.length > 0
                ? "text-bone-muted transition-colors hover:text-bone"
                : "cursor-default text-bone-subtle"
            }
          >
            {t("synaptic.matchedNodes", { count: matchedNodes.length })}
          </button>
          <span className="font-medium text-verdigris">
            {t("synaptic.savedTokens", {
              count: formatTokenCount(latestActivity.saved_tokens, i18n.language),
            })}
          </span>
          <span>{latestActivity.latency_ms} ms</span>
        </div>
      </div>

      {/* Expandable 12-item history feed */}
      {hudExpanded && recentFeed.length > 1 && (
        <div className="max-h-52 divide-y divide-rule overflow-y-auto border-t border-rule bg-void/75">
          {recentFeed.slice(1, MAX_RECENT_ACTIVITIES).map((item) => {
            const c = toLuminousPulseHex(resolveOperationPulseColor(item.operation, palette), 0.4);
            const hasMatches = item.matched_nodes.length > 0;
            const outdatedCount = item.matched_nodes.reduce(
              (acc, m) => acc + (m.outranked_by ? 1 : 0),
              0,
            );
            return (
              <button
                key={`${item.log_id}-${item.timestamp}`}
                type="button"
                disabled={!hasMatches}
                onClick={() => handleFocusActivityNodes(item)}
                title={item.query_text ?? undefined}
                className="flex w-full items-center justify-between gap-2 px-3.5 py-1.5 text-left font-mono text-[11px] transition-colors hover:bg-surface-2/80 disabled:cursor-default disabled:hover:bg-transparent"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: c }}
                    aria-hidden
                  />
                  <span className="shrink-0 font-semibold uppercase" style={{ color: c }}>
                    {t(`synaptic.ops.${item.operation}`)}
                  </span>
                  <span className="truncate text-bone-muted">
                    {item.query_text
                      ? `${formatAiClientName(item.client_name)} · ${item.query_text}`
                      : formatAiClientName(item.client_name)}
                  </span>
                </div>
                <span className="flex shrink-0 items-center gap-1.5 tabular-nums text-bone-subtle">
                  {outdatedCount > 0 && (
                    <span
                      title={t("synaptic.possiblyOutdatedHistory", { count: outdatedCount })}
                      className="inline-flex items-center text-ochre"
                    >
                      <AlertTriangle size={10} aria-hidden />
                    </span>
                  )}
                  <span>
                    {item.matched_nodes.length} · {item.latency_ms}ms
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
});
