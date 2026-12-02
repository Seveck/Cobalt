import { openTarget, parseOpenLink } from "@/lib/openLinks";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Markdown, { type Components, type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowUpRight, Check, Copy, ExternalLink } from "lucide-react";
import { MEMORY_CITATION_PATTERN, normalizeStreamingMarkdown } from "@/lib/assistant";
import type { AssistantCitation, Project, Uuid } from "@/types/contracts";
import { MemoryCitationChip } from "./MemoryCitationChip";

interface MdastNode {
  type: string;
  value?: string;
  children?: MdastNode[];
  data?: {
    hName?: string;
    hProperties?: Record<string, string>;
  };
}

interface HastNodeLike {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNodeLike[];
}

const SKIP_CITATION_ANCESTORS = new Set([
  "code",
  "inlineCode",
  "link",
  "linkReference",
  "definition",
  "html",
]);

function walkMdastForCitations(node: MdastNode): void {
  if (SKIP_CITATION_ANCESTORS.has(node.type) || !Array.isArray(node.children)) {
    return;
  }

  const nextChildren: MdastNode[] = [];
  let changed = false;

  for (const child of node.children) {
    if (child.type === "text" && typeof child.value === "string") {
      MEMORY_CITATION_PATTERN.lastIndex = 0;
      let lastIndex = 0;
      let match: RegExpExecArray | null;
      let matchedHere = false;

      while ((match = MEMORY_CITATION_PATTERN.exec(child.value)) !== null) {
        matchedHere = true;
        if (match.index > lastIndex) {
          nextChildren.push({
            type: "text",
            value: child.value.slice(lastIndex, match.index),
          });
        }
        const id = match[1]?.toLowerCase();
        if (id) {
          nextChildren.push({
            type: "cobaltMemoryCitation",
            data: {
              hName: "span",
              hProperties: {
                dataCobaltMemoryId: id,
              },
            },
            children: [],
          });
        }
        lastIndex = match.index + match[0].length;
      }

      if (matchedHere) {
        changed = true;
        if (lastIndex < child.value.length) {
          nextChildren.push({
            type: "text",
            value: child.value.slice(lastIndex),
          });
        }
      } else {
        nextChildren.push(child);
      }
    } else {
      walkMdastForCitations(child);
      nextChildren.push(child);
    }
  }

  if (changed) {
    node.children = nextChildren;
  }
}

function remarkMemoryCitations() {
  return (tree: MdastNode) => {
    walkMdastForCitations(tree);
  };
}

const REMARK_PLUGINS = [remarkGfm, remarkMemoryCitations];

function safeUrlTransform(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  // In-app "Llévame ahí" links (validated against the real screens).
  if (parseOpenLink(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol === "http:" || protocol === "https:" || protocol === "mailto:") {
      return trimmed;
    }
    return "";
  } catch {
    return "";
  }
}

function collectHastText(node: HastNodeLike): string {
  if (node.type === "text" && typeof node.value === "string") {
    return node.value;
  }
  if (!Array.isArray(node.children)) return "";
  return node.children.map(collectHastText).join("");
}

function extractFencedCodeInfo(preNode: ExtraProps["node"]): {
  language: string | null;
  code: string;
} | null {
  const hast = preNode as unknown as HastNodeLike | undefined;
  if (!hast || !Array.isArray(hast.children)) return null;

  const codeEl = hast.children.find(
    (child) => child.type === "element" && child.tagName === "code",
  );
  if (!codeEl) return null;

  let language: string | null = null;
  const rawClassName = codeEl.properties?.className;
  const classList = Array.isArray(rawClassName)
    ? rawClassName.filter((item): item is string => typeof item === "string")
    : typeof rawClassName === "string"
      ? rawClassName.split(/\s+/)
      : [];

  for (const cls of classList) {
    if (cls.startsWith("language-")) {
      const candidate = cls.slice("language-".length).trim();
      if (candidate) {
        language = candidate;
        break;
      }
    }
  }

  const rawText = collectHastText(codeEl);
  const code = rawText.endsWith("\n") ? rawText.slice(0, -1) : rawText;
  return { language, code };
}

function extractCitationIdFromSpanNode(spanNode: ExtraProps["node"]): string | null {
  const props = (spanNode as unknown as HastNodeLike | undefined)?.properties;
  if (!props) return null;
  const direct = props.dataCobaltMemoryId ?? props["data-cobalt-memory-id"];
  return typeof direct === "string" && direct.length > 0 ? direct : null;
}

interface MarkdownCodeBlockProps {
  language: string | null;
  code: string;
}

function MarkdownCodeBlock({ language, code }: MarkdownCodeBlockProps) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
      resetTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        resetTimerRef.current = null;
      }, 1800);
    } catch {
      // Clipboard write may fail if window loses focus.
    }
  }, [code]);

  return (
    <div className="my-2 overflow-hidden rounded-[2px] border border-rule bg-void">
      <div className="flex items-center justify-between gap-2 border-b border-rule/80 bg-surface px-2.5 py-1">
        <span className="truncate font-mono text-[10px] uppercase tracking-[0.08em] text-bone-subtle">
          {language ?? t("assistant.markdown.codeBlockFallback")}
        </span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          aria-label={copied ? t("common.copied") : t("assistant.markdown.copyCode")}
          className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-rule bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-bone-muted transition-colors hover:border-cobalt-rule hover:text-cobalt-ink focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
        >
          {copied ? (
            <>
              <Check size={10} className="text-verdigris" aria-hidden />
              <span className="text-verdigris">{t("common.copied")}</span>
            </>
          ) : (
            <>
              <Copy size={10} aria-hidden />
              <span>{t("common.copy")}</span>
            </>
          )}
        </button>
      </div>
      <pre className="m-0 overflow-x-auto px-3 py-2.5 font-mono text-[11px] leading-relaxed text-bone">
        <code className="block whitespace-pre">{code}</code>
      </pre>
    </div>
  );
}

interface AssistantMarkdownProps {
  content: string;
  citations: readonly AssistantCitation[];
  projectMap?: ReadonlyMap<Uuid, Project>;
  isStreaming?: boolean;
}

export const AssistantMarkdown = memo(function AssistantMarkdown({
  content,
  citations,
  projectMap,
  isStreaming = false,
}: AssistantMarkdownProps) {
  const normalizedContent = useMemo(
    () => normalizeStreamingMarkdown(content, isStreaming),
    [content, isStreaming],
  );

  const components = useMemo<Components>(
    () => ({
      h1: ({ children }) => (
        <h1 className="mt-3 mb-1.5 border-b border-rule/70 pb-1 text-sm font-semibold tracking-tight text-bone first:mt-0">
          {children}
        </h1>
      ),
      h2: ({ children }) => (
        <h2 className="mt-3 mb-1.5 text-[13px] font-semibold tracking-tight text-bone first:mt-0">
          {children}
        </h2>
      ),
      h3: ({ children }) => (
        <h3 className="mt-2.5 mb-1 text-xs font-semibold text-bone first:mt-0">{children}</h3>
      ),
      h4: ({ children }) => (
        <h4 className="mt-2 mb-1 text-xs font-medium text-bone first:mt-0">{children}</h4>
      ),
      h5: ({ children }) => (
        <h5 className="mt-2 mb-1 font-mono text-[11px] font-medium uppercase tracking-[0.06em] text-bone-muted first:mt-0">
          {children}
        </h5>
      ),
      h6: ({ children }) => (
        <h6 className="mt-2 mb-1 font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-bone-subtle first:mt-0">
          {children}
        </h6>
      ),
      p: ({ children }) => (
        <p className="my-1.5 leading-relaxed text-bone first:mt-0 last:mb-0">{children}</p>
      ),
      strong: ({ children }) => <strong className="font-semibold text-bone">{children}</strong>,
      em: ({ children }) => <em className="italic text-bone/95">{children}</em>,
      del: ({ children }) => <del className="text-bone-subtle line-through">{children}</del>,
      ul: ({ children }) => (
        <ul className="my-1.5 list-disc space-y-1 pl-4 text-bone first:mt-0 last:mb-0">
          {children}
        </ul>
      ),
      ol: ({ children }) => (
        <ol className="my-1.5 list-decimal space-y-1 pl-4 text-bone first:mt-0 last:mb-0">
          {children}
        </ol>
      ),
      li: ({ children }) => <li className="leading-relaxed [&>p]:my-0.5">{children}</li>,
      blockquote: ({ children }) => (
        <blockquote className="my-2 border-l-2 border-cobalt-rule bg-void/40 py-1 pr-2.5 pl-3 text-bone-muted">
          {children}
        </blockquote>
      ),
      hr: () => <hr className="my-2.5 border-t border-rule" />,
      table: ({ children }) => (
        <div className="my-2 overflow-x-auto rounded-[2px] border border-rule bg-void/70">
          <table className="w-full border-collapse text-left text-[11px]">{children}</table>
        </div>
      ),
      thead: ({ children }) => (
        <thead className="border-b border-rule bg-surface text-bone-muted">{children}</thead>
      ),
      tbody: ({ children }) => <tbody className="divide-y divide-rule/70">{children}</tbody>,
      tr: ({ children }) => <tr className="align-top">{children}</tr>,
      th: ({ children }) => (
        <th className="px-2.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-bone-muted">
          {children}
        </th>
      ),
      td: ({ children }) => <td className="px-2.5 py-1.5 text-bone">{children}</td>,
      pre: ({ node, children }) => {
        const info = extractFencedCodeInfo(node);
        if (info) {
          return <MarkdownCodeBlock language={info.language} code={info.code} />;
        }
        return (
          <pre className="my-2 overflow-x-auto rounded-[2px] border border-rule bg-void p-2.5 font-mono text-[11px] leading-relaxed text-bone">
            {children}
          </pre>
        );
      },
      code: ({ children }) => (
        <code className="rounded-[2px] border border-rule/80 bg-void/90 px-1 py-px font-mono text-[11px] text-cobalt-ink">
          {children}
        </code>
      ),
      a: ({ href, children }) => {
        const target = parseOpenLink(href);
        if (target) {
          return (
            <button
              type="button"
              onClick={() => openTarget(target)}
              className="my-0.5 inline-flex items-center gap-1.5 rounded-[2px] border border-cobalt-rule bg-cobalt-wash px-2 py-0.5 font-mono text-[11px] font-semibold text-cobalt-ink no-underline transition-colors hover:bg-cobalt hover:text-on-accent focus-visible:ring-1 focus-visible:ring-cobalt-ink focus-visible:outline-none"
            >
              <ArrowUpRight size={11} aria-hidden />
              <span>{children}</span>
            </button>
          );
        }
        const safeHref = href ? safeUrlTransform(href) : "";
        if (!safeHref) {
          return <span className="text-bone-muted">{children}</span>;
        }
        return (
          <a
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-baseline gap-0.5 text-cobalt-ink underline decoration-cobalt-rule underline-offset-2 transition-colors hover:text-cobalt-bright hover:decoration-cobalt-bright"
          >
            <span>{children}</span>
            <ExternalLink size={10} className="inline shrink-0 self-center opacity-80" aria-hidden />
          </a>
        );
      },
      input: ({ type, checked }) => {
        if (type === "checkbox") {
          return (
            <input
              type="checkbox"
              checked={Boolean(checked)}
              readOnly
              tabIndex={-1}
              aria-hidden
              className="mr-1.5 inline-block h-3 w-3 rounded-[1px] border border-rule-strong bg-void align-middle checked:border-cobalt checked:bg-cobalt"
            />
          );
        }
        return null;
      },
      span: ({ node, children, className }) => {
        const memoryId = extractCitationIdFromSpanNode(node);
        if (memoryId) {
          return (
            <MemoryCitationChip
              memoryId={memoryId}
              citations={citations}
              projectMap={projectMap}
              variant="inline"
            />
          );
        }
        return <span className={className}>{children}</span>;
      },
    }),
    [citations, projectMap],
  );

  return (
    <div className="min-w-0 break-words text-xs text-bone">
      <Markdown
        remarkPlugins={REMARK_PLUGINS}
        urlTransform={safeUrlTransform}
        skipHtml
        components={components}
      >
        {normalizedContent}
      </Markdown>
    </div>
  );
});
