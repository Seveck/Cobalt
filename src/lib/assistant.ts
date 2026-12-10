import type { TFunction } from "i18next";
import i18n from "@/i18n";
import { backendCall } from "@/lib/backend";
import { formatMemoryTitlePreview, pathBasename } from "@/lib/format";
import { getCachedSourceDocPath } from "@/lib/sourceDocCache";
import type {
  AssistantCitation,
  AssistantGraphAction,
  AssistantGroup,
  AssistantProviderKind,
  GraphNode,
  Memory,
  ProjectScope,
  Uuid,
} from "@/types/contracts";

export interface ProviderPresetMeta {
  kind: AssistantProviderKind;
  defaultBaseUrl: string | null;
  baseUrlRequired: boolean;
  defaultName: string;
  modelPlaceholder: string;
  baseUrlPlaceholder: string;
  typicallyNeedsKey: boolean;
}

export const PROVIDER_KIND_META: Record<AssistantProviderKind, ProviderPresetMeta> = {
  ollama: {
    kind: "ollama",
    defaultBaseUrl: "http://127.0.0.1:11434",
    baseUrlRequired: false,
    defaultName: "Ollama (local)",
    modelPlaceholder: "qwen2.5:7b",
    baseUrlPlaceholder: "http://127.0.0.1:11434",
    typicallyNeedsKey: false,
  },
  anthropic: {
    kind: "anthropic",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    baseUrlRequired: false,
    defaultName: "Claude",
    modelPlaceholder: "claude-sonnet-5-5",
    baseUrlPlaceholder: "https://api.anthropic.com/v1",
    typicallyNeedsKey: true,
  },
  open_ai: {
    kind: "open_ai",
    defaultBaseUrl: "https://api.openai.com/v1",
    baseUrlRequired: false,
    defaultName: "OpenAI",
    modelPlaceholder: "gpt-6.2-sol",
    baseUrlPlaceholder: "https://api.openai.com/v1",
    typicallyNeedsKey: true,
  },
  gemini: {
    kind: "gemini",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    baseUrlRequired: false,
    defaultName: "Gemini",
    modelPlaceholder: "gemini-3.5-flash-lite",
    baseUrlPlaceholder: "https://generativelanguage.googleapis.com/v1beta",
    typicallyNeedsKey: true,
  },
  open_ai_compatible: {
    kind: "open_ai_compatible",
    defaultBaseUrl: null,
    baseUrlRequired: true,
    defaultName: "OpenAI-compatible",
    modelPlaceholder: "openai/gpt-6.2-sol",
    baseUrlPlaceholder: "https://openrouter.ai/api/v1",
    typicallyNeedsKey: true,
  },
};

export const PROVIDER_KINDS: readonly AssistantProviderKind[] = [
  "ollama",
  "anthropic",
  "open_ai",
  "gemini",
  "open_ai_compatible",
] as const;

export const GEMINI_RECOMMENDED_MODEL = "gemini-3.5-flash-lite";

/**
 * Chat models per provider, offered in the model dropdown before the provider's own list
 * can be loaded (no key saved yet). The live list replaces them as soon as it loads, and
 * any other model can still be typed by hand.
 *
 * Every entry must be current AND able to call tools through the endpoint Cobalt uses,
 * because the assistant always sends tools. Checked 2026-12-10 against the official
 * model pages / registries (e.g. Ollama's gemma3 has no tools; OpenAI's gpt-6-luna and
 * gpt-6.1-terra only call tools on the Responses API; gpt-5* retire 2026-12-11).
 */
export const SUGGESTED_MODELS: Record<AssistantProviderKind, readonly string[]> = {
  ollama: ["qwen2.5:7b", "qwen3:4b", "llama3.1:8b", "llama3.2:3b", "mistral:7b"],
  anthropic: ["claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-5-5", "claude-fable-5-2"],
  open_ai: ["gpt-6.2-sol", "gpt-6.2-astra"],
  gemini: [
    GEMINI_RECOMMENDED_MODEL,
    "gemini-3.6-flash",
    "gemini-3.8-flash",
    "gemini-4-carbon",
    "gemini-3.1-pro-preview",
  ],
  open_ai_compatible: [],
};

function normalizeModelId(modelId: string): string {
  return modelId.trim().toLowerCase().replace(/^models\//, "");
}

const NON_CHAT_MODEL_PATTERNS: readonly RegExp[] = [
  /tts/i,
  /image/i,
  /imagen/i,
  /transcribe/i,
  /embedding/i,
  /(?:^|[-_/.:])embed(?:$|[-_/.:])/i,
  /lyria/i,
  /nano[-_ ]?banana/i,
  /(?:^|[-_/.:])veo(?:$|[-_/.:\d])/i,
  /(?:^|[-_/.:])audio(?:$|[-_/.:\d])/i,
  /audio[-_ ]?only/i,
  /omni[-_ ]?moderation/i,
  /(?:^|[-_/.:])realtime(?:$|[-_/.:\d])/i,
  /(?:^|[-_/.:])whisper(?:$|[-_/.:\d])/i,
  /(?:^|[-_/.:])dall[-_]?e(?:$|[-_/.:\d])/i,
];

/**
 * Returns true when a model identifier clearly refers to a non-chat endpoint
 * (TTS, image/video/music generation, transcription, embeddings, audio-only, etc.).
 */
export function isNonChatModel(modelId: string): boolean {
  const normalized = normalizeModelId(modelId);
  if (!normalized) return false;
  return NON_CHAT_MODEL_PATTERNS.some((pattern) => pattern.test(normalized));
}

/** Returns true when a model should display the "Recommended" badge for the given provider. */
export function isRecommendedModel(
  modelId: string,
  providerKind?: AssistantProviderKind,
): boolean {
  if (providerKind !== "gemini") return false;
  return normalizeModelId(modelId) === GEMINI_RECOMMENDED_MODEL;
}

/** Returns true for fast/lightweight flash or lite chat models. */
export function isFlashOrLiteModel(modelId: string): boolean {
  const normalized = normalizeModelId(modelId);
  return normalized.includes("flash") || normalized.includes("lite");
}

function modelSortTier(modelId: string, providerKind?: AssistantProviderKind): number {
  if (isNonChatModel(modelId)) return 3;
  if (isRecommendedModel(modelId, providerKind)) return 0;
  if (isFlashOrLiteModel(modelId)) return 1;
  return 2;
}

/**
 * Sort provider models by priority: recommended first, then flash/lite chat models,
 * then remaining chat models, with non-chat models (when shown) at the end.
 */
export function sortProviderModels(
  models: readonly string[],
  providerKind?: AssistantProviderKind,
): string[] {
  return [...models].sort(
    (a, b) => modelSortTier(a, providerKind) - modelSortTier(b, providerKind),
  );
}

/** Pick the best initial chat model from a fetched list when the form model field is empty. */
export function pickDefaultProviderModel(
  models: readonly string[],
  providerKind: AssistantProviderKind,
  preferredDefault?: string,
): string {
  if (models.length === 0) return "";
  const chatModels = sortProviderModels(
    models.filter((m) => !isNonChatModel(m)),
    providerKind,
  );
  const pool = chatModels.length > 0 ? chatModels : sortProviderModels(models, providerKind);
  const recommended = pool.find((m) => isRecommendedModel(m, providerKind));
  if (recommended) return recommended;
  if (preferredDefault && pool.includes(preferredDefault)) return preferredDefault;
  return pool[0] ?? "";
}

/**
 * Check whether the effective provider URL targets a local loopback endpoint
 * (`localhost`, `127.x.x.x`, or `::1`), matching `docs/ASSISTANT_SPEC.md`.
 */
export function isLocalProviderEndpoint(
  kind: AssistantProviderKind,
  baseUrl: string | null | undefined,
): boolean {
  const effective = baseUrl?.trim() || PROVIDER_KIND_META[kind].defaultBaseUrl;
  if (!effective) return false;
  try {
    const parsed = new URL(effective);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (host === "localhost" || host === "::1" || host === "0:0:0:0:0:0:0:1") {
      return true;
    }
    if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export type MessageSegment =
  | { kind: "text"; text: string }
  | { kind: "citation"; memoryId: Uuid };

export const MEMORY_CITATION_PATTERN =
  /\[memory:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/gi;

/** Split message content into plain text and inline `[memory:<UUID>]` citation segments. */
export function parseMessageSegments(content: string): MessageSegment[] {
  if (!content) return [];
  const segments: MessageSegment[] = [];
  let lastIndex = 0;
  MEMORY_CITATION_PATTERN.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = MEMORY_CITATION_PATTERN.exec(content)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ kind: "text", text: content.slice(lastIndex, match.index) });
    }
    const id = match[1];
    if (id) {
      segments.push({ kind: "citation", memoryId: id.toLowerCase() });
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < content.length) {
    segments.push({ kind: "text", text: content.slice(lastIndex) });
  }
  return segments;
}

/** Extract all unique cited memory UUIDs mentioned inline in `content`. */
export function extractInlineCitationIds(content: string): Uuid[] {
  const ids = new Set<Uuid>();
  MEMORY_CITATION_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MEMORY_CITATION_PATTERN.exec(content)) !== null) {
    const id = match[1];
    if (id) ids.add(id.toLowerCase());
  }
  return Array.from(ids);
}

/**
 * Make in-flight streaming Markdown safe for CommonMark/GFM parsing:
 * - Unclosed fenced code blocks already close at EOF per CommonMark,
 * - While inside an open fence, strip a partial trailing closing fence (` `` ` or ` ~ `)
 *   so stray backticks do not flicker inside the code block while streaming.
 */
export function normalizeStreamingMarkdown(raw: string, isStreaming: boolean): string {
  if (!isStreaming || !raw) return raw;

  const lines = raw.split(/\r?\n/);
  let openFenceChar: "`" | "~" | null = null;
  let openFenceLen = 0;

  for (const line of lines) {
    if (openFenceChar === null) {
      const openMatch = line.match(/^[ ]{0,3}(`{3,}|~{3,})/);
      if (openMatch && openMatch[1]) {
        const marker = openMatch[1];
        const rest = line.slice(openMatch[0].length);
        // Backtick info strings cannot contain backticks (CommonMark §4.5)
        if (marker[0] === "`" && rest.includes("`")) {
          continue;
        }
        openFenceChar = marker[0] === "~" ? "~" : "`";
        openFenceLen = marker.length;
      }
    } else {
      const closeRe =
        openFenceChar === "`" ? /^[ ]{0,3}(`{3,})[ \t]*$/ : /^[ ]{0,3}(~{3,})[ \t]*$/;
      const closeMatch = line.match(closeRe);
      if (closeMatch && closeMatch[1] && closeMatch[1].length >= openFenceLen) {
        openFenceChar = null;
        openFenceLen = 0;
      }
    }
  }

  if (openFenceChar !== null && lines.length > 0) {
    const lastLine = lines[lines.length - 1] ?? "";
    const partialCloseRe =
      openFenceChar === "`" ? /^[ ]{0,3}`{1,2}[ \t]*$/ : /^[ ]{0,3}~{1,2}[ \t]*$/;
    if (partialCloseRe.test(lastLine)) {
      return lines.slice(0, -1).join("\n");
    }
  }

  return raw;
}

const RAW_CODE_OR_JSON_START_RE =
  /^(?:```|~~~|\{\s*"|\[\s*[{"']|"[a-zA-Z0-9_$-]+"\s*:|import\s+\{|export\s+(?:default\s+|const\s+|function\s+|interface\s+|type\s+)|(?:const|let|var)\s+[a-zA-Z_$][\w$]*\s*=|return\s+|pub\s+(?:fn|struct|enum|mod|use)\s+|fn\s+[a-zA-Z_]\w*\s*\(|impl\s+|struct\s+[A-Z]\w*|class\s+[A-Z]\w*|def\s+[a-zA-Z_]\w*\s*\(|function\s+[a-zA-Z_]\w*\s*\(|(?:SELECT|INSERT\s+INTO|UPDATE\s+\w+\s+SET|CREATE\s+TABLE)\s+|<\/?[a-zA-Z][\w-]*[\s>])/i;
const MID_TEXT_PREFIX_RE = /^(?:\.{2,}|…|[}\]),;:=|&\\*<>]|->|=>|\/\*|\*\/|\/\/|---|===)/;
const DOTFILE_NAME_RE = /^\.[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/;
const CODE_SYNTAX_CHAR_RE = /[{}[\];=<>$\\|^~]/g;

function truncateAtWordBoundary(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const slice = text.slice(0, maxLen - 1);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(maxLen * 0.55) ? slice.slice(0, lastSpace) : slice;
  return `${cut.trimEnd()}…`;
}

function isRawMidTextOrCodeSnippet(candidate: string): boolean {
  const trimmed = candidate.trim();
  if (!trimmed) return true;
  if (!/[\p{L}\p{N}]{2}/u.test(trimmed)) return true;
  if (MID_TEXT_PREFIX_RE.test(trimmed)) return true;
  if (trimmed.startsWith(".") && !DOTFILE_NAME_RE.test(trimmed)) return true;
  if (RAW_CODE_OR_JSON_START_RE.test(trimmed)) return true;

  const compactLen = trimmed.replace(/\s+/g, "").length;
  const syntaxMatches = trimmed.match(CODE_SYNTAX_CHAR_RE);
  if (syntaxMatches && syntaxMatches.length >= 3 && syntaxMatches.length / Math.max(1, compactLen) > 0.18) {
    return true;
  }
  return false;
}

const PLACEHOLDER_CITATION_TITLE_RE =
  /^(?:(?:memory|memoria)(?:\s*#\s*[0-9a-f-]{1,36}|\s*[:-]?\s*(?=[0-9a-f-]*\d)[0-9a-f-]{4,36})?|untitled(?:\s+memory)?|(?:memoria\s+)?sin\s+t[ií]tulo|#[0-9a-f-]{4,36}|(?=[0-9a-f-]*\d)[0-9a-f]{8,36}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function isPlaceholderCitationTitle(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  return PLACEHOLDER_CITATION_TITLE_RE.test(trimmed);
}

function cleanCandidateTitle(raw: string, maxLen = 42): string | null {
  const trimmedRaw = raw.trim();
  if (!trimmedRaw || isPlaceholderCitationTitle(trimmedRaw)) return null;
  if (MID_TEXT_PREFIX_RE.test(trimmedRaw) || RAW_CODE_OR_JSON_START_RE.test(trimmedRaw)) {
    return null;
  }

  const firstLine =
    trimmedRaw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  if (!firstLine || isPlaceholderCitationTitle(firstLine)) return null;
  if (MID_TEXT_PREFIX_RE.test(firstLine) || RAW_CODE_OR_JSON_START_RE.test(firstLine)) {
    return null;
  }

  const normalized = formatMemoryTitlePreview(firstLine)
    .replace(/^[\s#>*\-•]+/, "")
    .replace(/^\d+[.)]\s+/, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

  if (isPlaceholderCitationTitle(normalized) || isRawMidTextOrCodeSnippet(normalized)) {
    return null;
  }

  return truncateAtWordBoundary(normalized, maxLen);
}

function extractBackendCitationRawTitle(citation: AssistantCitation): string | null {
  const raw = typeof citation.title === "string" ? citation.title.trim() : "";
  if (!raw || isPlaceholderCitationTitle(raw)) {
    return null;
  }
  return raw;
}

export type CitationSourceKind = "file" | "note";

/** Classify whether a cited memory represents an indexed file or a standalone note. */
export function deriveCitationSourceKind(node?: GraphNode | null): CitationSourceKind {
  if (!node) return "note";
  if (node.source_doc_id !== null) return "file";
  if (node.source_type === "note") return "note";
  if (node.source_type === "other") {
    return node.category === "code" || node.category === "doc" || node.category === "ocr"
      ? "file"
      : "note";
  }
  return "file";
}

export interface CitationTitleOptions {
  memoryId: Uuid;
  citations?: readonly AssistantCitation[] | null;
  graphNodes?: readonly GraphNode[] | null;
  sourceDocPath?: string | null;
  maxLen?: number;
  t?: TFunction;
}

/**
 * Derive a clean, human-readable title for a cited memory UUID:
 * 1) Clean title provided by the backend citation (never the generic literal "Memory"),
 * 2) Node's short title from the graph store (`node.preview`, never raw mid-text/code snippets),
 * 3) Source document file name,
 * 4) Localized untitled fallback ("Memoria sin título" / "Untitled memory").
 */
export function deriveCitationTitle({
  memoryId,
  citations,
  graphNodes,
  sourceDocPath,
  maxLen = 42,
  t,
}: CitationTitleOptions): string {
  const normalized = memoryId.toLowerCase();

  // 1) Backend citation clean title first (ignoring missing/placeholder values like "Memory")
  const citation = citations?.find((c) => c.memory_id.toLowerCase() === normalized);
  if (citation) {
    const backendRaw = extractBackendCitationRawTitle(citation);
    if (backendRaw) {
      const cleaned = cleanCandidateTitle(backendRaw, maxLen);
      if (cleaned) return cleaned;
    }
  }

  // 2) Fallback: node's short title from the graph store
  const node = graphNodes?.find((n) => n.id.toLowerCase() === normalized) ?? null;
  if (node && !node.is_encrypted) {
    const fromPreview = cleanCandidateTitle(node.preview, maxLen);
    if (fromPreview) return fromPreview;
  }

  // 3) Fallback: source document file name
  const resolvedPath =
    sourceDocPath ?? (node?.source_doc_id ? getCachedSourceDocPath(node.source_doc_id) : null);
  const fileName = pathBasename(resolvedPath);
  if (fileName && !isPlaceholderCitationTitle(fileName)) {
    return truncateAtWordBoundary(fileName, maxLen);
  }

  // 4) Final clean localized fallback (never literal "Memory")
  const translate = t ?? i18n.t.bind(i18n);
  return translate("assistant.citations.untitledMemory");
}

/** Derive a concise human-readable chip label for a cited memory UUID. */
export function deriveMemoryShortTitle(
  memoryId: Uuid,
  graphNodes?: readonly GraphNode[] | null,
  citations?: readonly AssistantCitation[] | null,
  maxLen = 38,
): string {
  return deriveCitationTitle({
    memoryId,
    citations,
    graphNodes,
    maxLen,
  });
}

/** Extract a tooltip excerpt for a cited memory UUID. */
export function deriveMemoryExcerpt(
  memoryId: Uuid,
  graphNodes?: readonly GraphNode[] | null,
  citations?: readonly AssistantCitation[] | null,
): string | null {
  const normalized = memoryId.toLowerCase();
  const citation = citations?.find((c) => c.memory_id.toLowerCase() === normalized);
  if (citation?.excerpt?.trim()) {
    return citation.excerpt.trim();
  }
  const node = graphNodes?.find((n) => n.id.toLowerCase() === normalized);
  if (node?.preview?.trim()) {
    return node.preview.trim();
  }
  return null;
}

/** Build a prefilled chat prompt citing a specific memory from NodeInspector. */
export function buildAskMemoryPrompt(memory: Memory, t: TFunction): string {
  const title = memory.is_encrypted
    ? `#${memory.id.slice(0, 8)}`
    : cleanCandidateTitle(memory.content, 48) || `#${memory.id.slice(0, 8)}`;
  return t("assistant.askAboutMemoryPrefill", {
    id: memory.id,
    title,
  });
}

/** Resolve all memory IDs represented by a saved AssistantGroup (explicit + optional query). */
export async function resolveGroupMemoryIds(group: AssistantGroup): Promise<Uuid[]> {
  const unique = new Set<Uuid>();
  for (let i = 0; i < group.memory_ids.length; i += 1) {
    const id = group.memory_ids[i];
    if (id) unique.add(id);
  }
  const query = group.query?.trim();

  if (query) {
    const scope: ProjectScope = group.project_id
      ? { kind: "project_and_global", project_id: group.project_id }
      : { kind: "all" };
    try {
      const response = await backendCall("search_memories", {
        query,
        scope,
        branch_id: null,
        top_k: 40,
        include_archived: false,
        filter: {
          source_types: [],
          categories: [],
          only_reusable: false,
          min_confidence: null,
        },
        rrf_override: null,
        record_hits: false,
      });
      for (const hit of response.hits) {
        if (hit.memory.id) unique.add(hit.memory.id);
      }
    } catch {
      // Keep any explicit memory IDs if search fails.
    }
  }

  return Array.from(unique);
}

/** Resolve memory IDs for an incoming `cobalt://assistant-graph-action` event. */
export async function resolveGraphActionMemoryIds(
  action: AssistantGraphAction,
  graphNodes?: readonly GraphNode[] | null,
): Promise<Uuid[]> {
  const unique = new Set<Uuid>();
  for (let i = 0; i < action.memory_ids.length; i += 1) {
    const id = action.memory_ids[i];
    if (id) unique.add(id);
  }
  if (unique.size > 0) {
    return Array.from(unique);
  }

  const query = action.query?.trim();
  if (query) {
    const scope: ProjectScope = action.project_id
      ? { kind: "project_and_global", project_id: action.project_id }
      : { kind: "all" };
    try {
      const response = await backendCall("search_memories", {
        query,
        scope,
        branch_id: null,
        top_k: 40,
        include_archived: false,
        filter: {
          source_types: [],
          categories: [],
          only_reusable: false,
          min_confidence: null,
        },
        rrf_override: null,
        record_hits: false,
      });
      for (const hit of response.hits) {
        if (hit.memory.id) unique.add(hit.memory.id);
      }
    } catch {
      // Fallback below if query fails.
    }
  }

  if (unique.size === 0 && action.project_id && graphNodes) {
    for (const node of graphNodes) {
      if (node.project_id === action.project_id && node.status === "active") {
        unique.add(node.id);
      }
    }
  }

  return Array.from(unique);
}

/** Format a compact relative timestamp using existing welcome.timeAgo i18n keys. */
export function formatAssistantRelativeTime(iso: string, t: TFunction): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) {
    return iso;
  }
  const diffMs = Math.max(0, Date.now() - parsed);
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) {
    return t("welcome.timeAgo.justNow");
  }
  if (diffMin < 60) {
    return t("welcome.timeAgo.minutes", { count: diffMin });
  }
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) {
    return t("welcome.timeAgo.hours", { count: diffHours });
  }
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) {
    return t("welcome.timeAgo.days", { count: diffDays });
  }
  try {
    return new Date(parsed).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
  } catch {
    return iso.slice(0, 10);
  }
}

/** Map a tool name from `AssistantDelta` (`kind: "tool_call"`) to a plain-language activity label. */
export function formatToolCallActivity(
  name: string,
  args: Record<string, unknown>,
  t: TFunction,
): string {
  const queryArg =
    typeof args.query === "string" && args.query.trim().length > 0 ? args.query.trim() : null;
  switch (name) {
    case "search_memory":
      return queryArg
        ? t("assistant.toolActivity.searchMemoryWithQuery", {
            query: queryArg.length > 32 ? `${queryArg.slice(0, 31)}…` : queryArg,
          })
        : t("assistant.toolActivity.searchMemory");
    case "get_memory":
      return t("assistant.toolActivity.getMemory");
    case "list_folders":
      return t("assistant.toolActivity.listFolders");
    case "stats":
      return t("assistant.toolActivity.stats");
    case "show_in_graph":
      return t("assistant.toolActivity.showInGraph");
    case "create_group":
      return t("assistant.toolActivity.createGroup");
    case "move_to_folder":
      return t("assistant.toolActivity.moveToFolder");
    case "archive_memory":
      return t("assistant.toolActivity.archiveMemory");
    default:
      return t("assistant.toolActivity.generic");
  }
}
