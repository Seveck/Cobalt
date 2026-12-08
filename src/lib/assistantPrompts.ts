import type { TFunction } from "i18next";
import { formatMemoryTitlePreview, pathBasename } from "@/lib/format";
import { isUnsortedProject } from "@/lib/projects";
import type {
  GraphNode,
  McpActivity,
  Project,
  ProjectStats,
  TelemetrySummary,
  Uuid,
} from "@/types/contracts";

export const MAX_PROMPT_TOPIC_LENGTH = 40;

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const MONTH_MS = 30 * 24 * 60 * 60 * 1000;

export type ExamplePromptCategory =
  | "active_folder"
  | "decision"
  | "recent_doc"
  | "preferences"
  | "largest_folder"
  | "recent_topic"
  | "recent_overview"
  | "onboarding";

export type ExamplePromptAction =
  | { kind: "send"; prompt: string }
  | { kind: "open_importer" };

export interface AssistantExamplePrompt {
  id: string;
  category: ExamplePromptCategory;
  label: string;
  action: ExamplePromptAction;
}

export interface BuildExamplePromptsInput {
  nodes: readonly GraphNode[];
  projects: readonly ProjectStats[];
  /** Cached `source_doc_id -> file_path` map for recent documents in scope. */
  sourceDocPaths: ReadonlyMap<Uuid, string>;
  /** Selected scope folder (`null` = all folders). */
  selectedProjectId: Uuid | null;
  telemetrySummary?: TelemetrySummary | null;
  recentActivity?: readonly McpActivity[];
  /** Incremented each time the assistant opens or starts a fresh conversation. */
  rotationSeed: number;
  nowMs?: number;
  t: TFunction;
  /** UI language: topics clearly written in another language are skipped (no mixed prompts). */
  language?: string;
}

const EN_WORDS = new Set(["the", "and", "of", "to", "with", "for", "is", "was", "user", "wanted", "when", "this", "that", "from", "on", "it", "be", "are", "not", "should", "must", "use", "uses", "instead", "after", "before", "without", "never", "always", "only", "add", "fix", "fixed"]);
const ES_WORDS = new Set(["el", "la", "los", "las", "de", "del", "y", "que", "con", "para", "por", "es", "un", "una", "en", "se", "no", "lo", "al"]);

/** `true` when a topic reads as the other UI language (es ↔ en). Names and mixed text: kept. */
export function topicInOtherLanguage(topic: string, language: string | undefined): boolean {
  if (!language) return false;
  const words = topic.toLowerCase().match(/[a-záéíóúñü]+/g) ?? [];
  let en = 0;
  let es = 0;
  for (const w of words) {
    if (EN_WORDS.has(w)) en += 1;
    if (ES_WORDS.has(w)) es += 1;
  }
  if (/[áéíóúñ¿¡]/.test(topic)) es += 2;
  if (/n['’]t\b|['’](s|re|ll|ve)\b/i.test(topic)) en += 2;
  // One clear sign of the other language and none of the UI language is enough.
  return language.startsWith("es") ? en >= 1 && es === 0 : es >= 1 && en === 0;
}

interface InternalCandidate extends AssistantExamplePrompt {
  folderId?: Uuid;
  topicKey?: string;
}

const COMMIT_LOG_RE = /^\s*commit\s+[0-9a-f]{5,40}\s+on\s+/i;
const RAW_CODE_OR_JSON_START_RE =
  /^(?:```|~~~|\{\s*"?|\[\s*[{"'\d]|"[a-zA-Z0-9_$-]+"\s*:|import\s+\{|export\s+(?:default\s+|const\s+|function\s+|interface\s+|type\s+)|(?:const|let|var)\s+[a-zA-Z_$][\w$]*\s*=|return\s+|pub\s+(?:fn|struct|enum|mod|use)\s+|fn\s+[a-zA-Z_]\w*\s*\(|impl\s+|struct\s+[A-Z]\w*|class\s+[A-Z]\w*|def\s+[a-zA-Z_]\w*\s*\(|function\s+[a-zA-Z_]\w*\s*\(|(?:SELECT|INSERT\s+INTO|UPDATE\s+\w+\s+SET|CREATE\s+TABLE)\s+|<\/?[a-zA-Z][\w-]*[\s>]|https?:\/\/|\/(?:home|Users|var|etc|tmp|usr|opt)\/|[A-Za-z]:\\)/i;
const MID_TEXT_PREFIX_RE = /^(?:\.{2,}|…|[}\]),;:=|&\\*<>]|->|=>|\/\*|\*\/|\/\/|---|===)/;
const BARE_SECTION_LABEL_RE =
  /^\[?(?:decisi[oó]n|decision|contexto?|context|raz[oó]n|reason|regla|rule|preferencia|preference|nota|note|resumen|summary)\]?\s*[:\-–—]?$/i;
const BOILERPLATE_PREFIX_RE =
  /^\[?(?:decisi[oó]n|decision|contexto?|context|regla|rule|preferencia|preference|nota|note|tema|topic)\]?\s*[:\-–—]\s*/i;
const DECISION_LEAD_IN_RE =
  /^(?:we\s+decided\s+(?:to|on|about)|decidimos(?:\s+que)?|se\s+decidi[oó](?:\s+que)?)\s+/i;
const FORBIDDEN_TOPIC_CHARS_RE = /[{}\[\];=<>$\\|^~`]/;
const CODE_TOKEN_SEQUENCE_RE = /(?:\/\/|\/\*|\*\/|::|=>|<\/|https?:\/\/|\bwww\.)/i;
const UUID_OR_LONG_HEX_RE =
  /(?:\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b[0-9a-f]{12,}\b)/i;
const MULTI_SEGMENT_PATH_RE = /(?:^|\s)[\w.-]+\/[\w.-]+\/[\w.-]+/;
const CODE_SYNTAX_CHAR_RE = /[{}[\];=<>$\\|^~]/g;

const TRAILING_DANGLING_WORDS = new Set([
  // Spanish
  "a", "al", "ante", "bajo", "con", "contra", "de", "del", "desde", "e", "el", "en",
  "entre", "hacia", "hasta", "la", "las", "lo", "los", "o", "para", "pero", "por",
  "que", "se", "sin", "sobre", "su", "sus", "u", "un", "una", "unas", "unos", "y",
  // English
  "a", "an", "and", "as", "at", "by", "for", "from", "in", "into", "of", "on", "or",
  "the", "to", "with",
]);

const IGNORED_FILENAMES = new Set([
  ".ds_store",
  "thumbs.db",
  "desktop.ini",
  ".gitkeep",
  ".keep",
]);

const LOW_SIGNAL_FILENAMES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lockb",
  "cargo.lock",
  "poetry.lock",
  "composer.lock",
  "gemfile.lock",
  ".gitignore",
  ".editorconfig",
]);

function parseIsoMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function truncateTextWithEllipsis(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  if (maxLen <= 1) return text.slice(0, maxLen);
  const slice = text.slice(0, maxLen - 1);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(maxLen * 0.5) ? slice.slice(0, lastSpace) : slice;
  return `${cut.trimEnd()}…`;
}

function truncateTopicCleanly(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;

  const words = text.split(/\s+/).filter(Boolean);
  if (words.length <= 1) {
    return truncateTextWithEllipsis(text, maxLen);
  }

  let acc = "";
  for (const word of words) {
    const candidate = acc ? `${acc} ${word}` : word;
    if (candidate.length > maxLen) break;
    acc = candidate;
  }

  if (!acc) {
    return truncateTextWithEllipsis(text, maxLen);
  }

  // Drop trailing dangling prepositions/articles so truncated topics read naturally
  const kept = acc.split(" ");
  while (kept.length > 2) {
    const tail = kept[kept.length - 1]?.toLowerCase().replace(/[.,;:!?-]+$/g, "") ?? "";
    if (!TRAILING_DANGLING_WORDS.has(tail)) break;
    kept.pop();
  }

  const trimmed = kept.join(" ").replace(/[.,;:!?\-–—]+$/g, "").trim();
  return trimmed.length >= 3 ? trimmed : truncateTextWithEllipsis(text, maxLen);
}

/** Clean a folder name to at most `maxLen` chars (default 40). */
export function cleanFolderLabel(raw: string | null | undefined, maxLen = MAX_PROMPT_TOPIC_LENGTH): string | null {
  if (!raw) return null;
  const normalized = raw.replace(/[\s\u00a0]+/g, " ").trim();
  if (!normalized || normalized.length < 1) return null;
  if (FORBIDDEN_TOPIC_CHARS_RE.test(normalized)) return null;
  return truncateTextWithEllipsis(normalized, maxLen);
}

/** Clean an imported document's basename to at most `maxLen` chars (preserving extension when truncated). */
export function cleanDocumentFilename(
  rawPath: string | null | undefined,
  maxLen = MAX_PROMPT_TOPIC_LENGTH,
): string | null {
  const base = pathBasename(rawPath);
  if (!base) return null;
  const normalized = base.replace(/[\s\u00a0]+/g, " ").trim();
  if (!normalized || normalized === "." || normalized === "..") return null;
  if (IGNORED_FILENAMES.has(normalized.toLowerCase())) return null;
  if (FORBIDDEN_TOPIC_CHARS_RE.test(normalized)) return null;

  const dotIdx = normalized.lastIndexOf(".");
  const stem = dotIdx > 0 ? normalized.slice(0, dotIdx) : normalized;
  if (UUID_OR_LONG_HEX_RE.test(stem) && stem.replace(/[0-9a-f_-]/gi, "").length === 0) {
    return null;
  }

  if (normalized.length <= maxLen) {
    return normalized;
  }

  if (dotIdx > 0) {
    const ext = normalized.slice(dotIdx);
    if (ext.length >= 2 && ext.length <= 10 && maxLen - ext.length - 1 >= 6) {
      const stemBudget = maxLen - ext.length - 1;
      return `${stem.slice(0, stemBudget).trimEnd()}…${ext}`;
    }
  }

  return truncateTextWithEllipsis(normalized, maxLen);
}

function looksLikeSingleCodeIdentifier(text: string): boolean {
  if (text.includes(" ")) return false;
  if (text.includes("_")) return true;
  if (/^[a-z]+[A-Z][a-zA-Z0-9]*$/.test(text)) return true;
  return false;
}

/**
 * Extract a clean, human-readable short topic (≤ 40 chars, no code/JSON)
 * from a memory preview for assistant example prompts.
 */
export function extractCleanPromptTopic(
  raw: string | null | undefined,
  maxLen = MAX_PROMPT_TOPIC_LENGTH,
): string | null {
  if (!raw) return null;
  const trimmedRaw = raw.trim();
  if (!trimmedRaw) return null;
  if (COMMIT_LOG_RE.test(trimmedRaw)) return null;
  if (RAW_CODE_OR_JSON_START_RE.test(trimmedRaw) || MID_TEXT_PREFIX_RE.test(trimmedRaw)) {
    return null;
  }

  const lines = trimmedRaw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^(?:```|~~~)/.test(line));

  let candidateLine = "";
  for (const line of lines) {
    if (BARE_SECTION_LABEL_RE.test(line)) continue;
    candidateLine = line;
    break;
  }
  if (!candidateLine) return null;
  if (RAW_CODE_OR_JSON_START_RE.test(candidateLine) || MID_TEXT_PREFIX_RE.test(candidateLine)) {
    return null;
  }

  // Strip markdown formatting and common structured prefixes
  let cleaned = formatMemoryTitlePreview(candidateLine)
    .replace(/^[\s#>*\-•]+/, "")
    .replace(/^\[[ xX]\]\s+/, "")
    .replace(/^\d+[.)]\s+/, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

  cleaned = cleaned.replace(BOILERPLATE_PREFIX_RE, "").trim();
  cleaned = cleaned.replace(DECISION_LEAD_IN_RE, "").trim();

  // Extract concise subject from "Context -> Decision -> Reason" structured memories
  if (/\s(?:->|→)\s/.test(cleaned)) {
    const segments = cleaned
      .split(/\s*(?:->|→)\s*/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 3);
    if (segments[0]) {
      cleaned = segments[0];
    }
  }

  // Prefer short heading before ":" (e.g. "Motor de búsqueda: usamos FTS5...")
  const colonIdx = cleaned.indexOf(":");
  if (colonIdx >= 3 && colonIdx <= maxLen - 2) {
    const left = cleaned.slice(0, colonIdx).trim();
    if (left.length >= 3 && !/\d$/.test(left) && !/^https?$/i.test(left)) {
      cleaned = left;
    }
  }

  // Take first sentence when concise enough
  const sentenceMatch = cleaned.match(/^(.{6,}?)[.?!](?:\s|$)/);
  if (sentenceMatch && sentenceMatch[1]) {
    cleaned = sentenceMatch[1].trim();
  }

  cleaned = cleaned
    .replace(/^["'«“]+/, "")
    .replace(/["'»”]+$/, "")
    .replace(/[.,;:!?\-–—]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (cleaned.length < 3) return null;
  if (!/[\p{L}]{2}/u.test(cleaned)) return null;
  if (MID_TEXT_PREFIX_RE.test(cleaned) || RAW_CODE_OR_JSON_START_RE.test(cleaned)) return null;
  if (FORBIDDEN_TOPIC_CHARS_RE.test(cleaned)) return null;
  if (CODE_TOKEN_SEQUENCE_RE.test(cleaned)) return null;
  if (UUID_OR_LONG_HEX_RE.test(cleaned)) return null;
  if (MULTI_SEGMENT_PATH_RE.test(cleaned)) return null;
  if (looksLikeSingleCodeIdentifier(cleaned)) return null;

  const compactLen = cleaned.replace(/\s+/g, "").length;
  const syntaxMatches = cleaned.match(CODE_SYNTAX_CHAR_RE);
  if (syntaxMatches && syntaxMatches.length / Math.max(1, compactLen) > 0.12) {
    return null;
  }

  const finalTopic = truncateTopicCleanly(cleaned, maxLen);
  if (finalTopic.length < 3 || finalTopic.length > maxLen) return null;
  return finalTopic;
}

/**
 * Return up to `limit` most recent unique `source_doc_id`s from active nodes
 * (respecting `selectedProjectId` when a specific folder scope is chosen).
 */
export function selectRecentSourceDocIds(
  nodes: readonly GraphNode[] | null | undefined,
  selectedProjectId: Uuid | null,
  limit = 6,
): Uuid[] {
  if (!nodes || nodes.length === 0 || limit <= 0) return [];
  const latestByDoc = new Map<Uuid, number>();

  for (const node of nodes) {
    if (node.status !== "active" || !node.source_doc_id) continue;
    if (selectedProjectId !== null && node.project_id !== selectedProjectId) continue;
    const ts = parseIsoMs(node.updated_at);
    const prev = latestByDoc.get(node.source_doc_id);
    if (prev === undefined || ts > prev) {
      latestByDoc.set(node.source_doc_id, ts);
    }
  }

  return Array.from(latestByDoc.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([docId]) => docId);
}

function buildOnboardingPrompts(
  selectedFolderName: string | null,
  t: TFunction,
): AssistantExamplePrompt[] {
  const firstPrompt = selectedFolderName
    ? t("assistant.emptyState.onboarding.whatCanISaveInFolder", { folder: selectedFolderName })
    : t("assistant.emptyState.onboarding.whatCanISave");

  return [
    {
      id: "onboarding:what-can-i-save",
      category: "onboarding",
      label: firstPrompt,
      action: { kind: "send", prompt: firstPrompt },
    },
    {
      id: "onboarding:import-first-files",
      category: "onboarding",
      label: t("assistant.emptyState.onboarding.importFirstFiles"),
      action: { kind: "open_importer" },
    },
    {
      id: "onboarding:how-to-organize",
      category: "onboarding",
      label: t("assistant.emptyState.onboarding.howToOrganize"),
      action: {
        kind: "send",
        prompt: t("assistant.emptyState.onboarding.howToOrganize"),
      },
    },
  ];
}

interface FolderEntry {
  project: Project;
  label: string;
  activeCount: number;
  totalTokens: number;
  weekScore: number;
  monthScore: number;
  updatedAtMs: number;
}

/**
 * Generate 3 varied, data-driven example prompts from THIS user's actual
 * graph, folders, and telemetry data — zero LLM calls, zero hardcoded project names.
 */
export function buildAssistantExamplePrompts({
  nodes,
  projects,
  sourceDocPaths,
  selectedProjectId,
  telemetrySummary,
  recentActivity,
  rotationSeed,
  nowMs = Date.now(),
  t,
  language,
}: BuildExamplePromptsInput): AssistantExamplePrompt[] {
  const activeNodes = nodes.filter((n) => n.status === "active");

  // Map project metadata from merged ProjectStats
  const projectById = new Map<Uuid, ProjectStats>();
  for (const stat of projects) {
    projectById.set(stat.project.id, stat);
  }

  const selectedFolderName =
    selectedProjectId !== null
      ? cleanFolderLabel(projectById.get(selectedProjectId)?.project.name)
      : null;

  // Detect brand-new / empty brain (no active memories and no populated folders)
  const hasAnyProjectVectors = projects.some(
    (s) => !s.project.is_archived && !isUnsortedProject(s.project) && s.vector_count > 0,
  );
  if (activeNodes.length === 0 && !hasAnyProjectVectors) {
    return buildOnboardingPrompts(selectedFolderName, t);
  }

  // Respect "Ámbito" selector strictly when a specific folder is chosen
  const scopedNodes =
    selectedProjectId !== null
      ? activeNodes.filter((n) => n.project_id === selectedProjectId)
      : activeNodes;

  if (selectedProjectId !== null && scopedNodes.length === 0) {
    const selectedStat = projectById.get(selectedProjectId);
    if (!selectedStat || selectedStat.vector_count === 0 || nodes.length > 0) {
      return buildOnboardingPrompts(selectedFolderName, t);
    }
  }

  const nodeById = new Map<Uuid, GraphNode>();
  for (const node of activeNodes) {
    nodeById.set(node.id, node);
  }

  // Build eligible folder entries (non-archived, non-unsorted, respecting scope)
  const folderEntries = new Map<Uuid, FolderEntry>();
  for (const stat of projects) {
    if (stat.project.is_archived || isUnsortedProject(stat.project)) continue;
    if (selectedProjectId !== null && stat.project.id !== selectedProjectId) continue;
    const label = cleanFolderLabel(stat.project.name);
    if (!label) continue;
    folderEntries.set(stat.project.id, {
      project: stat.project,
      label,
      activeCount: 0,
      totalTokens: stat.total_tokens,
      weekScore: 0,
      monthScore: 0,
      updatedAtMs: parseIsoMs(stat.project.updated_at),
    });
  }

  const weekCutoff = nowMs - WEEK_MS;
  const monthCutoff = nowMs - MONTH_MS;

  for (const node of scopedNodes) {
    if (!node.project_id) continue;
    const entry = folderEntries.get(node.project_id);
    if (!entry) continue;
    entry.activeCount += 1;
    const ts = parseIsoMs(node.updated_at);
    if (ts > entry.updatedAtMs) entry.updatedAtMs = ts;
    const weight = 1 + Math.min(3, node.hit_count * 0.25 + node.reuse_count * 0.5);
    if (ts >= weekCutoff) {
      entry.weekScore += weight;
    }
    if (ts >= monthCutoff) {
      entry.monthScore += weight;
    }
  }

  // Fallback count if graph nodes are still loading but list_projects returned stats
  if (nodes.length === 0) {
    for (const entry of folderEntries.values()) {
      const stat = projectById.get(entry.project.id);
      if (!stat || stat.vector_count <= 0) continue;
      entry.activeCount = stat.vector_count;
      if (entry.updatedAtMs >= weekCutoff) {
        entry.weekScore += Math.max(1, Math.min(5, stat.vector_count * 0.2));
      }
      if (entry.updatedAtMs >= monthCutoff) {
        entry.monthScore += Math.max(1, Math.min(5, stat.vector_count * 0.2));
      }
    }
  }

  // Incorporate live MCP telemetry activity if available in store
  if (recentActivity && recentActivity.length > 0) {
    for (const act of recentActivity) {
      const ts = parseIsoMs(act.timestamp);
      if (ts < monthCutoff) continue;
      for (const matched of act.matched_nodes) {
        const node = nodeById.get(matched.memory_id);
        if (!node?.project_id) continue;
        const entry = folderEntries.get(node.project_id);
        if (!entry) continue;
        if (ts >= weekCutoff) entry.weekScore += 1.5;
        entry.monthScore += 1.5;
      }
    }
  }

  // Use telemetry top_nodes as tie-breaker boost for active folders
  if (telemetrySummary?.top_nodes && telemetrySummary.top_nodes.length > 0) {
    for (const topNode of telemetrySummary.top_nodes) {
      if (!topNode.project_id) continue;
      const entry = folderEntries.get(topNode.project_id);
      if (!entry || entry.activeCount === 0) continue;
      const boost = 0.25 * Math.log1p(Math.max(0, topNode.hit_count + topNode.reuse_count));
      if (entry.weekScore > 0) entry.weekScore += boost;
      if (entry.monthScore > 0) entry.monthScore += boost;
    }
  }

  const populatedFolders = Array.from(folderEntries.values()).filter((e) => e.activeCount > 0);

  // ------------------------------------------------------------------
  // 1) Most active folder this week / this month
  // ------------------------------------------------------------------
  const activeFolderPool: InternalCandidate[] = [];
  const weeklyFolders = populatedFolders
    .filter((f) => f.weekScore > 0)
    .sort((a, b) => b.weekScore - a.weekScore || b.updatedAtMs - a.updatedAtMs);
  const monthlyFolders = populatedFolders
    .filter((f) => f.weekScore === 0 && f.monthScore > 0)
    .sort((a, b) => b.monthScore - a.monthScore || b.updatedAtMs - a.updatedAtMs);

  for (const folder of weeklyFolders.slice(0, 4)) {
    const prompt = t("assistant.emptyState.templates.activeFolderWeek", {
      folder: folder.label,
    });
    activeFolderPool.push({
      id: `active-week:${folder.project.id}`,
      category: "active_folder",
      label: prompt,
      action: { kind: "send", prompt },
      folderId: folder.project.id,
    });
  }
  for (const folder of monthlyFolders.slice(0, 4)) {
    const prompt = t("assistant.emptyState.templates.activeFolderMonth", {
      folder: folder.label,
    });
    activeFolderPool.push({
      id: `active-month:${folder.project.id}`,
      category: "active_folder",
      label: prompt,
      action: { kind: "send", prompt },
      folderId: folder.project.id,
    });
  }

  // ------------------------------------------------------------------
  // 2) Recent decision memory topic
  // ------------------------------------------------------------------
  const decisionPool: InternalCandidate[] = [];
  const usedDecisionTopics = new Set<string>();
  const decisionNodes = scopedNodes
    .filter((n) => n.category === "decision" && !n.is_encrypted)
    .sort((a, b) => {
      const diff = parseIsoMs(b.updated_at) - parseIsoMs(a.updated_at);
      if (diff !== 0) return diff;
      return b.hit_count + b.reuse_count - (a.hit_count + a.reuse_count);
    });

  for (const node of decisionNodes) {
    if (decisionPool.length >= 6) break;
    const topic = extractCleanPromptTopic(node.preview, MAX_PROMPT_TOPIC_LENGTH);
    if (!topic || topicInOtherLanguage(topic, language)) continue;
    const normKey = topic.toLowerCase();
    if (usedDecisionTopics.has(normKey)) continue;
    usedDecisionTopics.add(normKey);
    const prompt = t("assistant.emptyState.templates.decisionTopic", { topic });
    decisionPool.push({
      id: `decision:${node.id}`,
      category: "decision",
      label: prompt,
      action: { kind: "send", prompt },
      topicKey: normKey,
    });
  }

  // ------------------------------------------------------------------
  // 3) Most recent imported document
  // ------------------------------------------------------------------
  const recentDocPool: InternalCandidate[] = [];
  const docById = new Map<Uuid, { updatedAtMs: number; fileName: string; lowSignal: boolean }>();
  for (const node of scopedNodes) {
    if (!node.source_doc_id) continue;
    const rawPath = sourceDocPaths.get(node.source_doc_id);
    if (!rawPath) continue;
    const fileName = cleanDocumentFilename(rawPath, MAX_PROMPT_TOPIC_LENGTH);
    if (!fileName) continue;
    const ts = parseIsoMs(node.updated_at);
    const existing = docById.get(node.source_doc_id);
    if (!existing || ts > existing.updatedAtMs) {
      docById.set(node.source_doc_id, {
        updatedAtMs: ts,
        fileName,
        lowSignal: LOW_SIGNAL_FILENAMES.has(fileName.toLowerCase()),
      });
    }
  }

  const sortedDocs = Array.from(docById.entries()).sort((a, b) => {
    if (a[1].lowSignal !== b[1].lowSignal) return a[1].lowSignal ? 1 : -1;
    return b[1].updatedAtMs - a[1].updatedAtMs;
  });

  const seenFileNames = new Set<string>();
  for (const [docId, info] of sortedDocs) {
    if (recentDocPool.length >= 6) break;
    const key = info.fileName.toLowerCase();
    if (seenFileNames.has(key)) continue;
    seenFileNames.add(key);
    const prompt = t("assistant.emptyState.templates.recentDocument", { file: info.fileName });
    recentDocPool.push({
      id: `recent-doc:${docId}`,
      category: "recent_doc",
      label: prompt,
      action: { kind: "send", prompt },
    });
  }

  // ------------------------------------------------------------------
  // 4) Preferences / rules if any exist in scope
  // ------------------------------------------------------------------
  const preferencesPool: InternalCandidate[] = [];
  const hasPreferencesOrRules = scopedNodes.some(
    (n) => n.category === "preference" || n.is_core_pin,
  );
  if (hasPreferencesOrRules) {
    const prompt =
      selectedProjectId !== null && selectedFolderName
        ? t("assistant.emptyState.templates.preferencesInFolder", { folder: selectedFolderName })
        : t("assistant.emptyState.templates.preferences");
    preferencesPool.push({
      id: `preferences:${selectedProjectId ?? "all"}`,
      category: "preferences",
      label: prompt,
      action: { kind: "send", prompt },
    });
  }

  // ------------------------------------------------------------------
  // 5) Largest folder stats ("¿Qué hay en <carpeta>?")
  // ------------------------------------------------------------------
  const largestFolderPool: InternalCandidate[] = [];
  const largestFolders = [...populatedFolders].sort(
    (a, b) =>
      b.activeCount - a.activeCount ||
      b.totalTokens - a.totalTokens ||
      b.updatedAtMs - a.updatedAtMs,
  );

  for (const folder of largestFolders.slice(0, 5)) {
    const prompt = t("assistant.emptyState.templates.largestFolder", {
      folder: folder.label,
    });
    largestFolderPool.push({
      id: `largest-folder:${folder.project.id}`,
      category: "largest_folder",
      label: prompt,
      action: { kind: "send", prompt },
      folderId: folder.project.id,
    });
  }

  // ------------------------------------------------------------------
  // Secondary data-driven fallbacks (used only when primary pools < 3)
  // ------------------------------------------------------------------
  const recentTopicPool: InternalCandidate[] = [];
  const topicCandidates: Array<{ id: Uuid; preview: string; score: number }> = [];

  if (telemetrySummary?.top_nodes) {
    for (const topNode of telemetrySummary.top_nodes) {
      if (selectedProjectId !== null && topNode.project_id !== selectedProjectId) continue;
      const graphNode = nodeById.get(topNode.memory_id);
      if (graphNode?.is_encrypted || graphNode?.category === "decision") continue;
      topicCandidates.push({
        id: topNode.memory_id,
        preview: topNode.preview,
        score: 1_000_000 + topNode.hit_count * 10 + topNode.reuse_count * 20,
      });
    }
  }

  for (const node of scopedNodes) {
    if (node.is_encrypted || node.category === "decision") continue;
    if (node.category !== "note" && node.category !== "doc" && node.category !== "ocr") continue;
    topicCandidates.push({
      id: node.id,
      preview: node.preview,
      score: parseIsoMs(node.updated_at) / 1_000_000 + node.hit_count * 5,
    });
  }

  topicCandidates.sort((a, b) => b.score - a.score);
  const seenTopics = new Set<string>(usedDecisionTopics);
  for (const item of topicCandidates) {
    if (recentTopicPool.length >= 4) break;
    const topic = extractCleanPromptTopic(item.preview, MAX_PROMPT_TOPIC_LENGTH);
    if (!topic || topicInOtherLanguage(topic, language)) continue;
    const key = topic.toLowerCase();
    if (seenTopics.has(key)) continue;
    seenTopics.add(key);
    const prompt = t("assistant.emptyState.templates.recentTopic", { topic });
    recentTopicPool.push({
      id: `recent-topic:${item.id}`,
      category: "recent_topic",
      label: prompt,
      action: { kind: "send", prompt },
      topicKey: key,
    });
  }

  const overviewPool: InternalCandidate[] = [];
  if (selectedProjectId !== null && selectedFolderName) {
    const p1 = t("assistant.emptyState.templates.recentMemoriesInFolder", {
      folder: selectedFolderName,
    });
    const p2 = t("assistant.emptyState.templates.folderHighlights", {
      folder: selectedFolderName,
    });
    overviewPool.push(
      {
        id: `overview-recent:${selectedProjectId}`,
        category: "recent_overview",
        label: p1,
        action: { kind: "send", prompt: p1 },
      },
      {
        id: `overview-highlights:${selectedProjectId}`,
        category: "recent_overview",
        label: p2,
        action: { kind: "send", prompt: p2 },
      },
    );
  } else {
    const p1 = t("assistant.emptyState.templates.recentMemories");
    const p2 = t("assistant.emptyState.templates.topMemories");
    overviewPool.push(
      {
        id: "overview-recent:all",
        category: "recent_overview",
        label: p1,
        action: { kind: "send", prompt: p1 },
      },
      {
        id: "overview-top:all",
        category: "recent_overview",
        label: p2,
        action: { kind: "send", prompt: p2 },
      },
    );
  }

  // ------------------------------------------------------------------
  // Selection + rotation: pick 3 varied prompts across pools
  // ------------------------------------------------------------------
  const primaryPools = [
    activeFolderPool,
    decisionPool,
    recentDocPool,
    preferencesPool,
    largestFolderPool,
  ].filter((pool) => pool.length > 0);

  const secondaryPools = [recentTopicPool, overviewPool].filter((pool) => pool.length > 0);

  const seed = Math.max(0, Math.trunc(rotationSeed));
  const selected: InternalCandidate[] = [];
  const usedLabels = new Set<string>();
  const usedFolderIds = new Set<Uuid>();

  const pickFromPool = (
    pool: readonly InternalCandidate[],
    preferredIdx: number,
    avoidDuplicateFolder: boolean,
  ): InternalCandidate | null => {
    if (pool.length === 0) return null;
    for (let offset = 0; offset < pool.length; offset += 1) {
      const candidate = pool[(preferredIdx + offset) % pool.length];
      if (!candidate) continue;
      if (usedLabels.has(candidate.label.toLowerCase())) continue;
      if (
        avoidDuplicateFolder &&
        candidate.folderId &&
        usedFolderIds.has(candidate.folderId)
      ) {
        continue;
      }
      return candidate;
    }
    return null;
  };

  const commitCandidate = (candidate: InternalCandidate): void => {
    selected.push(candidate);
    usedLabels.add(candidate.label.toLowerCase());
    if (candidate.folderId) {
      usedFolderIds.add(candidate.folderId);
    }
  };

  // Rotate starting pool so consecutive opens surface fresh combinations
  const primaryCount = primaryPools.length;
  if (primaryCount > 0) {
    const stride = primaryCount === 4 ? 3 : primaryCount > 3 ? 2 : 1;
    const startPoolIdx = (seed * stride) % primaryCount;
    const deferredPools: Array<readonly InternalCandidate[]> = [];

    for (let i = 0; i < primaryCount && selected.length < 3; i += 1) {
      const pool = primaryPools[(startPoolIdx + i) % primaryCount];
      if (!pool) continue;
      const itemIdx = seed % pool.length;
      const avoidSameFolder = selectedProjectId === null && populatedFolders.length > 1;
      const picked = pickFromPool(pool, itemIdx, avoidSameFolder);
      if (picked) {
        commitCandidate(picked);
      } else {
        deferredPools.push(pool);
      }
    }

    // If avoiding same folder deferred a pool and we still need more, allow it now
    for (const pool of deferredPools) {
      if (selected.length >= 3) break;
      const picked = pickFromPool(pool, seed % pool.length, false);
      if (picked) commitCandidate(picked);
    }
  }

  // Fill remaining slots from secondary pools (one per category first)
  for (let i = 0; i < secondaryPools.length && selected.length < 3; i += 1) {
    const pool = secondaryPools[(seed + i) % secondaryPools.length];
    if (!pool) continue;
    const picked = pickFromPool(pool, seed % pool.length, false);
    if (picked) commitCandidate(picked);
  }

  // Final pass: if still < 3 (e.g. narrow folder with only decisions), pick extra distinct items
  if (selected.length < 3) {
    const allPools = [...primaryPools, ...secondaryPools];
    for (const pool of allPools) {
      if (selected.length >= 3) break;
      for (let offset = 0; offset < pool.length && selected.length < 3; offset += 1) {
        const picked = pickFromPool(pool, (seed + offset) % pool.length, false);
        if (picked) commitCandidate(picked);
      }
    }
  }

  return selected.slice(0, 3).map(({ id, category, label, action }) => ({
    id,
    category,
    label,
    action,
  }));
}
