import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useShallow } from "zustand/react/shallow";
import { Clock, Loader2, Plug, RefreshCw, ShieldAlert, Unlock, Users } from "lucide-react";
import { EasedRow } from "@/components/shell/EasedRow";
import { ErrorAlert, Skeleton } from "@/components/ui";
import { parseAgentIdentity } from "@/lib/format";
import { staggerStyle } from "@/lib/motion";
import { GENERAL_FOLDER_COLOR, resolveProjectColor } from "@/lib/projects";
import { usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";
import {
  AGENTS_POLL_INTERVAL_MS,
  useAgentsStore,
  useMemoryStore,
  useSettingsStore,
  useUiStore,
} from "@/stores";
import type { BoardEntry, BoardKind, Claim, Project, Uuid } from "@/types/contracts";

const ROW_EXIT_FADE_MS = 220;
const ROW_EXIT_COLLAPSE_MS = 280;
const ROW_EXIT_TOTAL_MS = ROW_EXIT_FADE_MS + ROW_EXIT_COLLAPSE_MS;
const ROW_ENTER_MS = 260;
const ROW_EASE_CURVE = "cubic-bezier(0.4, 0, 0.2, 1)";

const BOARD_KIND_STYLES: Record<BoardKind, string> = {
  decision: "border-cobalt-rule bg-cobalt-wash text-cobalt-ink",
  blocker: "border-cinnabar-rule bg-cinnabar-wash text-cinnabar",
  next: "border-ochre-rule bg-ochre-wash text-ochre",
  done: "border-verdigris-rule bg-verdigris-wash text-verdigris",
  note: "border-rule-strong bg-surface-2 text-bone-muted",
};

function formatCountdown(expiresAt: string, nowMs: number, t: TFunction): string {
  const targetMs = Date.parse(expiresAt);
  if (Number.isNaN(targetMs)) return "—";
  const diffSec = Math.floor((targetMs - nowMs) / 1000);
  if (diffSec <= 0) return t("agents.expired");

  const hours = Math.floor(diffSec / 3600);
  const minutes = Math.floor((diffSec % 3600) / 60);
  const seconds = diffSec % 60;

  let time: string;
  if (hours > 0) {
    time = `${hours}h ${String(minutes).padStart(2, "0")}m`;
  } else if (minutes > 0) {
    time = `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  } else {
    time = `${seconds}s`;
  }
  return t("agents.expiresIn", { time });
}

function formatRelativeTime(createdAt: string, nowMs: number, t: TFunction): string {
  const targetMs = Date.parse(createdAt);
  if (Number.isNaN(targetMs)) return createdAt;
  const diffSec = Math.max(0, Math.floor((nowMs - targetMs) / 1000));
  if (diffSec < 60) return t("agents.relative.justNow");
  if (diffSec < 3600) {
    return t("agents.relative.minutesAgo", { count: Math.floor(diffSec / 60) });
  }
  if (diffSec < 86400) {
    return t("agents.relative.hoursAgo", { count: Math.floor(diffSec / 3600) });
  }
  return t("agents.relative.daysAgo", { count: Math.floor(diffSec / 86400) });
}

function resolveProjectBadge(
  projectId: Uuid | null,
  projectsById: Map<Uuid, Project>,
  t: TFunction,
): { name: string; color: string } {
  if (projectId === null) {
    return { name: t("agents.globalProject"), color: GENERAL_FOLDER_COLOR };
  }
  const project = projectsById.get(projectId);
  if (!project) {
    return { name: projectId.slice(0, 8), color: GENERAL_FOLDER_COLOR };
  }
  return { name: project.name, color: resolveProjectColor(project) };
}

/** Eases item reordering inside a list container using FLIP transforms. */
function useFlipReorder(containerRef: React.RefObject<HTMLDivElement | null>, keysSig: string) {
  const reducedMotion = usePrefersReducedMotion();
  const prevTopsRef = useRef<Map<string, number>>(new Map());
  const prevOrderRef = useRef<Array<{ id: string; exiting: boolean }>>([]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) {
      prevTopsRef.current = new Map();
      prevOrderRef.current = [];
      return;
    }

    const elements = Array.from(container.querySelectorAll<HTMLElement>("[data-flip-id]"));
    const currentIds = new Set<string>();
    const currentOrder: Array<{ id: string; exiting: boolean }> = [];
    for (const el of elements) {
      const id = el.dataset.flipId;
      if (!id) continue;
      const exiting = el.dataset.exiting === "true";
      currentIds.add(id);
      currentOrder.push({ id, exiting });
    }

    // Any row sitting below an exiting or just-removed row already moved with
    // the exiting row's collapse transition; refresh its stored position without
    // re-animating it so it never double-jumps after a collapse finishes.
    const skipFlipIds = new Set<string>();
    let sawExitingOrRemoved = false;
    for (const prev of prevOrderRef.current) {
      if (prev.exiting || !currentIds.has(prev.id)) {
        sawExitingOrRemoved = true;
        continue;
      }
      if (sawExitingOrRemoved) {
        skipFlipIds.add(prev.id);
      }
    }

    for (const el of elements) {
      if (el.dataset.exiting === "true") continue;
      if (el.style.transform || el.style.transition) {
        el.style.transition = "";
        el.style.transform = "";
      }
    }

    const containerTop = container.getBoundingClientRect().top;
    const nextTops = new Map<string, number>();
    const moves: Array<{ el: HTMLElement; deltaY: number }> = [];

    for (const el of elements) {
      const id = el.dataset.flipId;
      if (!id || el.dataset.exiting === "true") continue;
      const top = el.getBoundingClientRect().top - containerTop;
      nextTops.set(id, top);

      if (reducedMotion || skipFlipIds.has(id)) continue;
      const prevTop = prevTopsRef.current.get(id);
      if (prevTop === undefined) continue;
      const deltaY = prevTop - top;
      if (Math.abs(deltaY) < 1) continue;

      moves.push({ el, deltaY });
    }

    const rafIds: number[] = [];
    if (moves.length > 0) {
      for (const { el, deltaY } of moves) {
        el.style.transition = "none";
        el.style.transform = `translateY(${deltaY}px)`;
      }
      void container.offsetHeight;
      rafIds.push(
        requestAnimationFrame(() => {
          for (const { el } of moves) {
            el.style.transition = `transform ${ROW_EXIT_COLLAPSE_MS}ms ${ROW_EASE_CURVE}`;
            el.style.transform = "";
          }
        }),
      );
    }

    prevTopsRef.current = nextTops;
    prevOrderRef.current = currentOrder;
    return () => {
      for (const id of rafIds) cancelAnimationFrame(id);
    };
  }, [containerRef, keysSig, reducedMotion]);
}

interface AnimatedItem<T> {
  item: T;
  key: string;
  exiting: boolean;
}

function reconcileAnimatedItems<T>(
  prev: AnimatedItem<T>[],
  nextItems: T[],
  getKey: (item: T) => string,
): { merged: AnimatedItem<T>[]; newlyExiting: string[]; revived: string[] } {
  const nextSet = new Set(nextItems.map(getKey));
  const result: AnimatedItem<T>[] = nextItems.map((item) => ({
    item,
    key: getKey(item),
    exiting: false,
  }));
  const newlyExiting: string[] = [];
  const revived: string[] = [];

  for (let i = 0; i < prev.length; i++) {
    const entry = prev[i];
    if (!entry) continue;
    if (nextSet.has(entry.key)) {
      if (entry.exiting) revived.push(entry.key);
      continue;
    }

    if (!entry.exiting) newlyExiting.push(entry.key);
    const exitingEntry: AnimatedItem<T> = entry.exiting ? entry : { ...entry, exiting: true };

    let anchorKey: string | null = null;
    for (let j = i + 1; j < prev.length; j++) {
      const candidate = prev[j];
      if (candidate && nextSet.has(candidate.key)) {
        anchorKey = candidate.key;
        break;
      }
    }

    if (anchorKey === null) {
      result.push(exitingEntry);
    } else {
      const insertAt = result.findIndex((r) => r.key === anchorKey);
      if (insertAt === -1) {
        result.push(exitingEntry);
      } else {
        result.splice(insertAt, 0, exitingEntry);
      }
    }
  }

  return { merged: result, newlyExiting, revived };
}

/** Keeps removed list items rendered for the two-stage fade + collapse exit. */
function useAnimatedList<T>(
  items: T[],
  getKey: (item: T) => string,
  reducedMotion: boolean,
): AnimatedItem<T>[] {
  const getKeyRef = useRef(getKey);
  getKeyRef.current = getKey;

  const [rendered, setRendered] = useState<AnimatedItem<T>[]>(() =>
    items.map((item) => ({ item, key: getKeyRef.current(item), exiting: false })),
  );
  const timersRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    if (reducedMotion) {
      for (const timerId of timersRef.current.values()) {
        window.clearTimeout(timerId);
      }
      timersRef.current.clear();
      setRendered(items.map((item) => ({ item, key: getKeyRef.current(item), exiting: false })));
      return;
    }

    setRendered((prev) => {
      const { merged, newlyExiting, revived } = reconcileAnimatedItems(
        prev,
        items,
        getKeyRef.current,
      );

      for (const key of revived) {
        const existingTimer = timersRef.current.get(key);
        if (existingTimer !== undefined) {
          window.clearTimeout(existingTimer);
          timersRef.current.delete(key);
        }
      }

      for (const key of newlyExiting) {
        const existingTimer = timersRef.current.get(key);
        if (existingTimer !== undefined) {
          window.clearTimeout(existingTimer);
        }
        const timerId = window.setTimeout(() => {
          timersRef.current.delete(key);
          setRendered((current) => current.filter((entry) => !(entry.key === key && entry.exiting)));
        }, ROW_EXIT_TOTAL_MS + 24);
        timersRef.current.set(key, timerId);
      }

      return merged;
    });
  }, [items, reducedMotion]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timerId of timers.values()) {
        window.clearTimeout(timerId);
      }
      timers.clear();
    };
  }, []);

  return rendered;
}

function AnimatedRow({
  flipId,
  exiting,
  reducedMotion,
  children,
}: {
  flipId: string;
  exiting: boolean;
  reducedMotion: boolean;
  children: ReactNode;
}) {
  const rowRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const el = rowRef.current;
    if (!el) return;

    if (!exiting || reducedMotion) {
      el.style.transition = "";
      el.style.height = "";
      el.style.paddingTop = "";
      el.style.paddingBottom = "";
      el.style.borderTopWidth = "";
      el.style.opacity = "";
      el.style.transform = "";
      el.style.overflow = "";
      return;
    }

    const height = el.getBoundingClientRect().height;
    const computed = window.getComputedStyle(el);
    el.style.transition = "none";
    el.style.height = `${height}px`;
    el.style.paddingTop = computed.paddingTop;
    el.style.paddingBottom = computed.paddingBottom;
    el.style.borderTopWidth = computed.borderTopWidth;
    el.style.opacity = "1";
    el.style.transform = "translateX(0px)";
    el.style.overflow = "hidden";
    void el.offsetHeight;

    const rafId = requestAnimationFrame(() => {
      el.style.transition = [
        `opacity ${ROW_EXIT_FADE_MS}ms ${ROW_EASE_CURVE}`,
        `transform ${ROW_EXIT_FADE_MS}ms ${ROW_EASE_CURVE}`,
        `height ${ROW_EXIT_COLLAPSE_MS}ms ${ROW_EASE_CURVE} ${ROW_EXIT_FADE_MS}ms`,
        `padding-top ${ROW_EXIT_COLLAPSE_MS}ms ${ROW_EASE_CURVE} ${ROW_EXIT_FADE_MS}ms`,
        `padding-bottom ${ROW_EXIT_COLLAPSE_MS}ms ${ROW_EASE_CURVE} ${ROW_EXIT_FADE_MS}ms`,
        `border-top-width ${ROW_EXIT_COLLAPSE_MS}ms ${ROW_EASE_CURVE} ${ROW_EXIT_FADE_MS}ms`,
      ].join(", ");
      el.style.opacity = "0";
      el.style.transform = "translateX(8px)";
      el.style.height = "0px";
      el.style.paddingTop = "0px";
      el.style.paddingBottom = "0px";
      el.style.borderTopWidth = "0px";
    });

    return () => cancelAnimationFrame(rafId);
  }, [exiting, reducedMotion]);

  return (
    <div
      ref={rowRef}
      data-flip-id={flipId}
      data-exiting={exiting ? "true" : undefined}
      aria-hidden={exiting || undefined}
      className={`border-t border-rule py-3 ${exiting ? "pointer-events-none" : ""}`}
    >
      {children}
    </div>
  );
}

function AgentIdentityLabel({
  raw,
  emphasized = false,
}: {
  raw: string;
  emphasized?: boolean;
}) {
  const { name, place, tag } = parseAgentIdentity(raw);
  return (
    <span
      title={raw}
      className="inline-flex min-w-0 flex-wrap items-baseline font-mono text-[11px]"
    >
      <span className={emphasized ? "font-medium text-bone" : "text-bone"}>{name}</span>
      {place && (
        <span className="text-bone-muted">
          {" · "}
          {place}
        </span>
      )}
      {tag && (
        <span className="ml-1 text-[10px] tabular-nums text-bone-subtle/70">#{tag}</span>
      )}
    </span>
  );
}

interface ClaimRowProps {
  claim: Claim;
  index: number;
  nowMs: number;
  projectName: string;
  projectColor: string;
  releasing: boolean;
  reducedMotion: boolean;
  onRelease: (id: Uuid) => void;
}

const ClaimRow = memo(function ClaimRow({
  claim,
  index,
  nowMs,
  projectName,
  projectColor,
  releasing,
  reducedMotion,
  onRelease,
}: ClaimRowProps) {
  const { t } = useTranslation();
  const countdown = formatCountdown(claim.expires_at, nowMs, t);
  const expired = Date.parse(claim.expires_at) <= nowMs;

  return (
    <div
      className={`${reducedMotion ? "" : "cobalt-stagger-item "}flex flex-wrap items-start justify-between gap-3 transition-colors duration-200 ease-out`}
      style={
        reducedMotion
          ? undefined
          : {
              ...staggerStyle(index, 20),
              animationDuration: `${ROW_ENTER_MS}ms`,
              animationTimingFunction: ROW_EASE_CURVE,
            }
      }
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-[2px] border border-cobalt-rule bg-cobalt-wash px-2 py-0.5 font-mono text-[11px] font-medium text-cobalt-ink">
            {claim.scope}
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-rule bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-bone-muted">
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: projectColor }}
              aria-hidden
            />
            {projectName}
          </span>
          <AgentIdentityLabel raw={claim.holder} />
        </div>

        {claim.note && (
          <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-bone-muted">
            {claim.note}
          </p>
        )}

        <div className="flex items-center gap-1.5 font-mono text-[10px] tabular-nums">
          <Clock
            size={11}
            className={expired ? "text-cinnabar" : "text-bone-subtle"}
            aria-hidden
          />
          <span className={expired ? "text-cinnabar" : "text-bone-subtle"}>{countdown}</span>
        </div>
      </div>

      <button
        type="button"
        disabled={releasing}
        onClick={() => onRelease(claim.id)}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-[2px] border border-rule-strong bg-surface-2 px-2.5 py-1 font-mono text-[11px] text-bone-muted transition-colors duration-200 ease-out hover:border-cinnabar-rule hover:bg-cinnabar-wash hover:text-cinnabar disabled:opacity-45"
      >
        {releasing ? (
          <Loader2 size={11} className="animate-spin" aria-hidden />
        ) : (
          <Unlock size={11} aria-hidden />
        )}
        <span>{releasing ? t("agents.releasing") : t("agents.release")}</span>
      </button>
    </div>
  );
});

interface BoardEntryRowProps {
  entry: BoardEntry;
  index: number;
  nowMs: number;
  projectName: string;
  projectColor: string;
  reducedMotion: boolean;
}

const BoardEntryRow = memo(function BoardEntryRow({
  entry,
  index,
  nowMs,
  projectName,
  projectColor,
  reducedMotion,
}: BoardEntryRowProps) {
  const { t } = useTranslation();

  return (
    <article
      className={`${reducedMotion ? "" : "cobalt-stagger-item "}transition-colors duration-200 ease-out`}
      style={
        reducedMotion
          ? undefined
          : {
              ...staggerStyle(index, 18),
              animationDuration: `${ROW_ENTER_MS}ms`,
              animationTimingFunction: ROW_EASE_CURVE,
            }
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-[0.06em] ${BOARD_KIND_STYLES[entry.kind]}`}
          >
            {t(`agents.kind.${entry.kind}`)}
          </span>
          <AgentIdentityLabel raw={entry.author} emphasized />
          {entry.task && (
            <span className="rounded-[2px] border border-rule bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-bone-muted">
              {entry.task}
            </span>
          )}
          <span className="inline-flex items-center gap-1 font-mono text-[10px] text-bone-subtle">
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: projectColor }}
              aria-hidden
            />
            {projectName}
          </span>
        </div>

        <time
          dateTime={entry.created_at}
          className="font-mono text-[10px] tabular-nums text-bone-subtle"
        >
          {formatRelativeTime(entry.created_at, nowMs, t)}
        </time>
      </div>

      <p className="mt-1.5 whitespace-pre-wrap break-words text-xs leading-relaxed text-bone">
        {entry.text}
      </p>
    </article>
  );
});

export function AgentsView() {
  const { t } = useTranslation();
  const {
    claims,
    board,
    loading,
    hasLoaded,
    unsupported,
    releasingIds,
    error,
    fetchCoordination,
    releaseClaim,
  } = useAgentsStore(
    useShallow((s) => ({
      claims: s.claims,
      board: s.board,
      loading: s.loading,
      hasLoaded: s.hasLoaded,
      unsupported: s.unsupported,
      releasingIds: s.releasingIds,
      error: s.error,
      fetchCoordination: s.fetchCoordination,
      releaseClaim: s.releaseClaim,
    })),
  );
  const openConnectorsSection = useUiStore((s) => s.openConnectorsSection);
  const optionalTools = useSettingsStore((s) => s.settings.mcp.optional_tools);
  const projectStats = useMemoryStore((s) => s.graph?.projects);

  const projectsById = useMemo(() => {
    const map = new Map<Uuid, Project>();
    if (!projectStats) return map;
    for (const item of projectStats) {
      map.set(item.project.id, item.project);
    }
    return map;
  }, [projectStats]);

  const newestBoardFirst = useMemo(() => [...board].reverse(), [board]);

  const reducedMotion = usePrefersReducedMotion();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const claimsListRef = useRef<HTMLDivElement | null>(null);
  const boardListRef = useRef<HTMLDivElement | null>(null);

  const animatedClaims = useAnimatedList(claims, (c) => c.id, reducedMotion);
  const animatedBoard = useAnimatedList(newestBoardFirst, (e) => String(e.seq), reducedMotion);

  const claimsKeySig = useMemo(
    () => animatedClaims.map((c) => `${c.key}:${c.exiting ? 1 : 0}`).join(","),
    [animatedClaims],
  );
  const boardKeySig = useMemo(
    () => animatedBoard.map((e) => `${e.key}:${e.exiting ? 1 : 0}`).join(","),
    [animatedBoard],
  );

  useFlipReorder(claimsListRef, claimsKeySig);
  useFlipReorder(boardListRef, boardKeySig);

  // Poll get_coordination every 4s only while this view is mounted.
  useEffect(() => {
    void fetchCoordination({ silent: useAgentsStore.getState().hasLoaded });
    const pollId = window.setInterval(() => {
      void fetchCoordination({ silent: true });
    }, AGENTS_POLL_INTERVAL_MS);
    return () => window.clearInterval(pollId);
  }, [fetchCoordination]);

  // 1s tick for live claim countdowns and relative board timestamps.
  useEffect(() => {
    const tickId = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(tickId);
  }, []);

  const coordinateEnabled = !unsupported && optionalTools.includes("coordinate");
  const showEmptyState =
    unsupported ||
    (hasLoaded && !loading && !error && animatedClaims.length === 0 && animatedBoard.length === 0);

  return (
    <div className="h-full overflow-y-auto bg-void p-6 lg:p-8">
      <div className="mx-auto max-w-6xl space-y-6">
        {/* Header */}
        <header className="flex flex-wrap items-end justify-between gap-4 border-b border-rule pb-5">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-bone sm:text-3xl">
              {t("agents.title")}
            </h1>
            <p className="mt-1.5 text-sm text-bone-muted">{t("agents.subtitle")}</p>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={() => void fetchCoordination()}
            className="inline-flex items-center gap-1.5 rounded-[2px] border border-rule-strong bg-surface px-3 py-1.5 font-mono text-xs text-bone-muted transition-colors hover:text-bone disabled:opacity-45"
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} aria-hidden />
            <span>{t("common.refresh")}</span>
          </button>
        </header>

        <EasedRow layer="z-20">
          {!unsupported && error && <ErrorAlert error={error} />}
        </EasedRow>

        {loading && !hasLoaded && !unsupported ? (
          <div className="space-y-6" aria-busy="true" aria-label={t("shell.loading")}>
            <section className="space-y-3 rounded-[2px] border border-rule bg-surface p-5">
              <Skeleton className="h-3 w-28" />
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </section>
            <section className="space-y-3 rounded-[2px] border border-rule bg-surface p-5">
              <Skeleton className="h-3 w-32" />
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </section>
          </div>
        ) : showEmptyState ? (
          <section className="cobalt-view-fade rounded-[2px] border border-rule bg-surface px-6 py-14 text-center">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-[2px] border border-cobalt-rule bg-cobalt-wash text-cobalt-ink">
              <Users size={20} aria-hidden />
            </div>
            <EasedRow layer="z-10">
              <div
                key={coordinateEnabled ? "empty-active" : "empty-disabled"}
                className={reducedMotion ? "" : "cobalt-view-fade"}
              >
                <h2 className="mt-4 text-xl font-semibold tracking-tight text-bone">
                  {coordinateEnabled ? t("agents.emptyActiveTitle") : t("agents.emptyTitle")}
                </h2>
                <p className="mx-auto mt-2 max-w-md text-xs leading-relaxed text-bone-muted">
                  {coordinateEnabled ? t("agents.emptyActiveDesc") : t("agents.emptyDesc")}
                </p>
                {!coordinateEnabled && (
                  <div className="mt-5 flex items-center justify-center">
                    <button
                      type="button"
                      onClick={() => openConnectorsSection("ai_tools")}
                      className="inline-flex items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt px-4 py-2 font-mono text-xs font-semibold text-bone transition-colors hover:bg-cobalt-bright"
                    >
                      <Plug size={13} aria-hidden />
                      <span>{t("agents.emptyAction")}</span>
                    </button>
                  </div>
                )}
              </div>
            </EasedRow>
          </section>
        ) : (
          <div className="cobalt-view-fade space-y-6">
            {/* Active claims */}
            <section className="rounded-[2px] border border-rule bg-surface p-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-bone-subtle">
                  {t("agents.claimsTitle")}
                </h2>
                <span className="font-mono text-[10px] tabular-nums text-bone-subtle">
                  {t("agents.claimsCount", { count: claims.length })}
                </span>
              </div>

              {animatedClaims.length === 0 ? (
                <div
                  className={`${reducedMotion ? "" : "cobalt-view-fade "}mt-4 flex items-center gap-2 border-t border-rule pt-4 text-xs text-bone-subtle`}
                >
                  <ShieldAlert size={13} aria-hidden />
                  <span>{t("agents.claimsEmpty")}</span>
                </div>
              ) : (
                <div ref={claimsListRef} className="mt-4">
                  {animatedClaims.map(({ item: claim, key, exiting }, idx) => {
                    const badge = resolveProjectBadge(claim.project_id, projectsById, t);
                    return (
                      <AnimatedRow
                        key={key}
                        flipId={key}
                        exiting={exiting}
                        reducedMotion={reducedMotion}
                      >
                        <ClaimRow
                          claim={claim}
                          index={idx}
                          nowMs={nowMs}
                          projectName={badge.name}
                          projectColor={badge.color}
                          releasing={Boolean(releasingIds[claim.id]) || exiting}
                          reducedMotion={reducedMotion}
                          onRelease={(id) => void releaseClaim(id)}
                        />
                      </AnimatedRow>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Shared board */}
            <section className="rounded-[2px] border border-rule bg-surface p-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-bone-subtle">
                  {t("agents.boardTitle")}
                </h2>
                <span className="font-mono text-[10px] tabular-nums text-bone-subtle">
                  {t("agents.boardCount", { count: newestBoardFirst.length })}
                </span>
              </div>

              {animatedBoard.length === 0 ? (
                <div
                  className={`${reducedMotion ? "" : "cobalt-view-fade "}mt-4 border-t border-rule pt-4 text-xs text-bone-subtle`}
                >
                  {t("agents.boardEmpty")}
                </div>
              ) : (
                <div ref={boardListRef} className="mt-4">
                  {animatedBoard.map(({ item: entry, key, exiting }, idx) => {
                    const badge = resolveProjectBadge(entry.project_id, projectsById, t);
                    return (
                      <AnimatedRow
                        key={key}
                        flipId={key}
                        exiting={exiting}
                        reducedMotion={reducedMotion}
                      >
                        <BoardEntryRow
                          entry={entry}
                          index={idx}
                          nowMs={nowMs}
                          projectName={badge.name}
                          projectColor={badge.color}
                          reducedMotion={reducedMotion}
                        />
                      </AnimatedRow>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
