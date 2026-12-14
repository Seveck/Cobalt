import {
  memo,
  useEffect,
  useId,
  useMemo,
  useState,
  type ReactNode,
  type TransitionEvent,
} from "react";
import { useTranslation } from "react-i18next";
import {
  BookOpen,
  ChevronDown,
  Loader2,
  RefreshCw,
  ShieldCheck,
  StopCircle,
  User,
} from "lucide-react";
import { GemIcon } from "@/components/icons/GemIcon";
import { ErrorAlert } from "@/components/ui";
import {
  extractInlineCitationIds,
  formatToolCallActivity,
  isLocalProviderEndpoint,
  parseMessageSegments,
} from "@/lib/assistant";
import { toDisplayError } from "@/lib/friendlyError";
import { usePrefersReducedMotion } from "@/lib/usePrefersReducedMotion";
import type { StreamingTurn } from "@/stores";
import type {
  AssistantAction,
  AssistantCitation,
  AssistantMessage,
  AssistantProvider,
  Project,
  Uuid,
} from "@/types/contracts";
import { AssistantActionCard } from "./AssistantActionCard";
import { AssistantMarkdown } from "./AssistantMarkdown";
import { MemoryCitationChip } from "./MemoryCitationChip";

interface RenderedUserTextProps {
  text: string;
  citations: readonly AssistantCitation[];
  projectMap: ReadonlyMap<Uuid, Project>;
}

function RenderedUserText({ text, citations, projectMap }: RenderedUserTextProps) {
  const segments = useMemo(() => parseMessageSegments(text), [text]);
  return (
    <div className="space-y-1 text-xs leading-relaxed whitespace-pre-wrap break-words text-bone">
      {segments.map((seg, idx) =>
        seg.kind === "text" ? (
          <span key={idx}>{seg.text}</span>
        ) : (
          <MemoryCitationChip
            key={`${seg.memoryId}-${idx}`}
            memoryId={seg.memoryId}
            citations={citations}
            projectMap={projectMap}
            variant="inline"
          />
        ),
      )}
    </div>
  );
}

function collectCitedMemoryIds(
  citations: readonly AssistantCitation[],
  content?: string,
): Uuid[] {
  const seen = new Set<string>();
  const result: Uuid[] = [];

  for (const c of citations) {
    if (!c.memory_id) continue;
    const key = c.memory_id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(c.memory_id);
  }

  if (content) {
    for (const id of extractInlineCitationIds(content)) {
      const key = id.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(id);
    }
  }

  return result;
}

interface CollapsibleDisclosureProps {
  icon: ReactNode;
  summary: string;
  children: ReactNode;
  className?: string;
}

function CollapsibleDisclosure({
  icon,
  summary,
  children,
  className = "mt-2.5 border-t border-rule/80 pt-2",
}: CollapsibleDisclosureProps) {
  const { t } = useTranslation();
  const prefersReducedMotion = usePrefersReducedMotion();
  const contentId = useId();
  const [expanded, setExpanded] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [visualOpen, setVisualOpen] = useState(false);

  useEffect(() => {
    if (expanded) {
      if (!mounted) {
        setMounted(true);
        if (prefersReducedMotion) {
          setVisualOpen(true);
        }
        return;
      }
      if (prefersReducedMotion) {
        setVisualOpen(true);
        return;
      }
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setVisualOpen(true);
        });
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        window.cancelAnimationFrame(raf2);
      };
    }

    setVisualOpen(false);
    if (!mounted) {
      return;
    }
    if (prefersReducedMotion) {
      setMounted(false);
      return;
    }
    const timerId = window.setTimeout(() => {
      setMounted(false);
    }, 280);
    return () => {
      window.clearTimeout(timerId);
    };
  }, [expanded, mounted, prefersReducedMotion]);

  const handleTransitionEnd = (event: TransitionEvent<HTMLDivElement>) => {
    if (
      event.target === event.currentTarget &&
      event.propertyName === "grid-template-rows" &&
      !expanded
    ) {
      setMounted(false);
    }
  };

  return (
    <div className={className}>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={contentId}
        onClick={() => setExpanded((v) => !v)}
        className="group flex w-full flex-wrap items-start justify-between gap-x-3 gap-y-1 rounded-[2px] text-left font-mono text-[10px] leading-[1.5] text-bone-subtle transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] hover:text-bone focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
      >
        <span className="flex min-w-0 flex-[1_1_180px] items-start gap-1.5">
          <span className="flex h-[1.5em] shrink-0 items-center">{icon}</span>
          <span className="min-w-0 break-words">{summary}</span>
        </span>
        <span className="ml-auto inline-flex h-[1.5em] shrink-0 items-center gap-1 whitespace-nowrap font-medium text-cobalt-ink group-hover:underline">
          <span>
            {expanded ? t("assistant.citations.showLess") : t("assistant.citations.showMore")}
          </span>
          <ChevronDown
            size={11}
            aria-hidden
            className={`transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
              expanded ? "rotate-180" : ""
            }`}
          />
        </span>
      </button>

      <div
        id={contentId}
        data-open={visualOpen ? "true" : "false"}
        aria-hidden={!expanded}
        inert={!expanded}
        onTransitionEnd={handleTransitionEnd}
        className="cobalt-collapse"
      >
        <div className="cobalt-collapse-inner">
          {mounted && <div className="pt-2">{children}</div>}
        </div>
      </div>
    </div>
  );
}

interface AssistantMessageBubbleProps {
  message: AssistantMessage;
  actions: readonly AssistantAction[];
  projectMap: ReadonlyMap<Uuid, Project>;
  providerById: ReadonlyMap<Uuid, AssistantProvider>;
}

export const AssistantMessageBubble = memo(function AssistantMessageBubble({
  message,
  actions,
  projectMap,
  providerById,
}: AssistantMessageBubbleProps) {
  const { t } = useTranslation();

  const isUser = message.role === "user";

  const citedMemoryIds = useMemo(
    () => collectCitedMemoryIds(message.citations, message.content),
    [message.citations, message.content],
  );

  const uniqueSentIds = useMemo(
    () => Array.from(new Set(message.sent_memory_ids.filter(Boolean))),
    [message.sent_memory_ids],
  );

  const provider = message.provider_id ? providerById.get(message.provider_id) ?? null : null;
  const providerIsLocal = provider
    ? isLocalProviderEndpoint(provider.kind, provider.base_url)
    : false;

  const displayError = useMemo(
    () =>
      message.error && message.status !== "cancelled"
        ? toDisplayError(message.error, t, {
            command: "assistant_send",
            model: provider?.model ?? null,
          })
        : null,
    [message.error, message.status, provider?.model, t],
  );

  if (isUser) {
    return (
      <div className="flex justify-end">
        <div className="max-w-[88%] rounded-[2px] border border-cobalt-rule/75 bg-cobalt-wash/75 px-3 py-2.5 text-bone">
          <div className="mb-1 flex items-center justify-end gap-1.5 font-mono text-[9px] uppercase tracking-[0.1em] text-cobalt-ink/90">
            <User size={10} aria-hidden />
          </div>
          <RenderedUserText
            text={message.content}
            citations={message.citations}
            projectMap={projectMap}
          />
        </div>
      </div>
    );
  }

  const sentBoardItems = message.sent_board_items > 0 ? message.sent_board_items : 0;
  const sentLabel =
    sentBoardItems > 0
      ? t("assistant.citations.sentToProviderWithBoard", {
          memories: t("assistant.citations.sentMemoriesCount", {
            count: uniqueSentIds.length,
          }),
          board: t("assistant.citations.sentBoardNotes", {
            count: sentBoardItems,
          }),
        })
      : uniqueSentIds.length === 0
        ? t("assistant.citations.sentToProviderZero")
        : t("assistant.citations.sentToProvider", { count: uniqueSentIds.length });

  return (
    <div className="space-y-2">
      <div className="rounded-[2px] border border-rule bg-surface-2/85 px-3.5 py-3">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-cobalt-ink">
            <GemIcon size={10} aria-hidden />
            {provider ? provider.name : t("assistant.title")}
          </span>

          {message.status === "cancelled" && (
            <span className="inline-flex items-center gap-1 rounded-[2px] border border-ochre-rule bg-ochre-wash px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.08em] text-ochre">
              <StopCircle size={9} aria-hidden />
              {t("assistant.streaming.cancelledBadge")}
            </span>
          )}
        </div>

        {message.content.trim().length > 0 && (
          <AssistantMarkdown
            content={message.content}
            citations={message.citations}
            projectMap={projectMap}
          />
        )}

        {displayError && (
          <div className={message.content.trim().length > 0 ? "mt-2.5" : ""}>
            <ErrorAlert error={displayError} compact />
          </div>
        )}

        {/* Consulted / cited memories — collapsed single row by default */}
        {citedMemoryIds.length > 0 && (
          <CollapsibleDisclosure
            icon={<BookOpen size={10} className="shrink-0 opacity-80" aria-hidden />}
            summary={t("assistant.citations.consultedCount", { count: citedMemoryIds.length })}
            className="mt-2.5 border-t border-rule/80 pt-2"
          >
            <div className="space-y-1">
              {citedMemoryIds.map((memoryId) => (
                <MemoryCitationChip
                  key={memoryId}
                  memoryId={memoryId}
                  citations={message.citations}
                  projectMap={projectMap}
                  variant="list"
                />
              ))}
            </div>
          </CollapsibleDisclosure>
        )}

        {/* Audit disclosure: "Enviado al proveedor: N memorias" */}
        {message.status !== "streaming" && (
          <CollapsibleDisclosure
            icon={<ShieldCheck size={10} className="shrink-0 opacity-80" aria-hidden />}
            summary={sentLabel}
            className={
              citedMemoryIds.length > 0
                ? "mt-2 border-t border-rule/70 pt-2"
                : "mt-2.5 border-t border-rule/70 pt-2"
            }
          >
            <div className="space-y-2 rounded-[2px] border border-rule bg-void/80 p-2.5 text-[11px] text-bone-muted">
              <p>
                {providerIsLocal
                  ? t("assistant.citations.sentDetailLocal")
                  : t("assistant.citations.sentDetailRemote")}
              </p>
              {uniqueSentIds.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {uniqueSentIds.map((id) => (
                    <MemoryCitationChip
                      key={id}
                      memoryId={id}
                      citations={message.citations}
                      projectMap={projectMap}
                      variant="compact"
                    />
                  ))}
                </div>
              )}
            </div>
          </CollapsibleDisclosure>
        )}
      </div>

      {/* Pending / executed / rejected / undone action cards attached to this message */}
      {actions.length > 0 && (
        <div className="space-y-2 pl-2">
          {actions.map((action) => (
            <AssistantActionCard
              key={action.id}
              conversationId={message.conversation_id}
              action={action}
              projectMap={projectMap}
            />
          ))}
        </div>
      )}
    </div>
  );
});

interface StreamingTurnBubbleProps {
  turn: StreamingTurn;
  actions: readonly AssistantAction[];
  projectMap: ReadonlyMap<Uuid, Project>;
  activeProvider: AssistantProvider | null;
}

export const StreamingTurnBubble = memo(function StreamingTurnBubble({
  turn,
  actions,
  projectMap,
  activeProvider,
}: StreamingTurnBubbleProps) {
  const { t } = useTranslation();
  const prefersReducedMotion = usePrefersReducedMotion();

  const latestTool = turn.toolCalls[turn.toolCalls.length - 1] ?? null;
  const citedMemoryIds = useMemo(
    () => collectCitedMemoryIds(turn.citations, turn.text),
    [turn.citations, turn.text],
  );

  return (
    <div className="space-y-2">
      <div className="rounded-[2px] border border-cobalt-rule/75 bg-surface-2/90 px-3.5 py-3">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-cobalt-ink">
            <Loader2
              size={10}
              className={prefersReducedMotion ? "" : "animate-spin"}
              aria-hidden
            />
            {activeProvider ? activeProvider.name : t("assistant.title")}
          </span>
        </div>

        {/* Subtle tool-call activity indicator */}
        {turn.toolCalls.length > 0 && (
          <div className="mb-2 space-y-1">
            {turn.toolCalls.map((call, idx) => {
              const isCurrent =
                idx === turn.toolCalls.length - 1 && !turn.text && turn.retryingAttempt === null;
              return (
                <div
                  key={call.id}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-[2px] border border-rule bg-void/75 px-2 py-1 font-mono text-[10px] text-bone-muted"
                >
                  {isCurrent && (
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-cobalt-ink" />
                  )}
                  <span className="truncate">
                    {formatToolCallActivity(call.name, call.arguments, t)}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {/* Subtle retry status line when provider is temporarily overloaded */}
        {turn.retryingAttempt !== null && (
          <div
            role="status"
            aria-live="polite"
            className="mb-2 flex items-center gap-1.5 font-mono text-[11px] text-ochre"
          >
            <RefreshCw
              size={11}
              className={`shrink-0 ${prefersReducedMotion ? "" : "animate-spin"}`}
              aria-hidden
            />
            <span>
              {t("assistant.streaming.retrying", { attempt: turn.retryingAttempt })}
            </span>
          </div>
        )}

        {turn.text.length > 0 ? (
          <div className="relative">
            <AssistantMarkdown
              content={turn.text}
              citations={turn.citations}
              projectMap={projectMap}
              isStreaming
            />
            {!prefersReducedMotion && turn.retryingAttempt === null && (
              <span
                aria-hidden
                className="mt-1 inline-block h-3 w-1.5 animate-pulse bg-cobalt-ink align-middle"
              />
            )}
          </div>
        ) : !latestTool && turn.retryingAttempt === null ? (
          <div className="font-mono text-[11px] text-bone-subtle">
            {t("assistant.streaming.thinking")}
          </div>
        ) : null}

        {citedMemoryIds.length > 0 && (
          <CollapsibleDisclosure
            icon={<BookOpen size={10} className="shrink-0 opacity-80" aria-hidden />}
            summary={t("assistant.citations.consultedCount", { count: citedMemoryIds.length })}
            className="mt-2.5 border-t border-rule/80 pt-2"
          >
            <div className="space-y-1">
              {citedMemoryIds.map((memoryId) => (
                <MemoryCitationChip
                  key={memoryId}
                  memoryId={memoryId}
                  citations={turn.citations}
                  projectMap={projectMap}
                  variant="list"
                />
              ))}
            </div>
          </CollapsibleDisclosure>
        )}
      </div>

      {actions.length > 0 && (
        <div className="space-y-2 pl-2">
          {actions.map((action) => (
            <AssistantActionCard
              key={action.id}
              conversationId={turn.conversationId}
              action={action}
              projectMap={projectMap}
            />
          ))}
        </div>
      )}
    </div>
  );
});
