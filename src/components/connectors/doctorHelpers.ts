import { AI_CLIENT_LABELS, formatAiClientName } from "@/lib/format";
import type { DoctorCheck } from "@/types/contracts";

export type MemorySystemEntryKind = "server" | "plugin" | "entry";

export interface ParsedMemorySystemFinding {
  client: string | null;
  file: string | null;
  entry: string | null;
  entryKind: MemorySystemEntryKind;
  rawDetail: string | null;
  showRawDetail: boolean;
}

const OTHER_MEMORY_ID = "other_memory_systems";
const OTHER_MEMORY_PREFIX = "other_memory_systems.";

/** Known AI client identifiers & display labels sorted longest-first for reliable substring matching. */
const KNOWN_CLIENT_TOKENS: ReadonlyArray<{ pattern: RegExp; canonical: string }> = [
  { pattern: /\bclaude[\s_-]+desktop\b/i, canonical: "claude_desktop" },
  { pattern: /\bclaude[\s_-]+code\b/i, canonical: "claude_code" },
  { pattern: /\bgemini[\s_-]+cli\b/i, canonical: "gemini_cli" },
  { pattern: /\bcodex[\s_-]+cli\b/i, canonical: "codex_cli" },
  { pattern: /\b(?:google[\s_-]+)?antigravity(?:[\s_-]+(?:cli|ide))?\b/i, canonical: "antigravity" },
  { pattern: /\broo[\s_-]+code\b/i, canonical: "roo_code" },
  { pattern: /\bvs[\s_-]*code\b/i, canonical: "vs_code" },
  { pattern: /\bwindsurf\b/i, canonical: "windsurf" },
  { pattern: /\bopencode\b/i, canonical: "opencode" },
  { pattern: /\bcursor\b/i, canonical: "cursor" },
  { pattern: /\bcline\b/i, canonical: "cline" },
  { pattern: /\bcodex\b/i, canonical: "codex" },
  { pattern: /\bgemini\b/i, canonical: "gemini" },
  { pattern: /\bclaude\b/i, canonical: "claude" },
  { pattern: /\bagy\b/i, canonical: "antigravity" },
  { pattern: /\bzed\b/i, canonical: "zed" },
];

const GENERIC_ID_SEGMENTS: ReadonlySet<string> = new Set([
  "mcp",
  "mcp_server",
  "mcp_servers",
  "mcpservers",
  "server",
  "servers",
  "plugin",
  "plugins",
  "enabledplugins",
  "enabled_plugins",
  "extension",
  "extensions",
  "config",
  "file",
  "entry",
  "finding",
  "system",
  "memory",
]);

const FILE_EXT_RE = /\.(?:jsonc?|toml|ya?ml|md|txt|ini|conf|cfg|db|sqlite)$/i;
const PATH_WITH_EXT_RE =
  /(?:~[/\\]|[A-Za-z]:[/\\]|%[A-Za-z0-9_]+%[/\\]|\$HOME[/\\]|\/(?:home|Users|etc|opt|var|tmp|mnt|root|usr)\/|\.\/|\.\.\/)[^\n,;()[\]"'<>`]*?\.(?:jsonc?|toml|ya?ml|md|txt|ini|conf|cfg|db|sqlite)(?=$|[\s),;])/i;
const PATH_TOKEN_RE =
  /(?:~[/\\]|[A-Za-z]:[/\\]|%[A-Za-z0-9_]+%[/\\]|\$HOME[/\\]|\/(?:home|Users|etc|opt|var|tmp|mnt|root|usr)\/|\.\/|\.\.\/)[^\s,;()[\]"'<>`]+|(?:^|[\s(])(\/[^\s,;()[\]"'<>`]+\.(?:jsonc?|toml|ya?ml|md|txt|ini|conf|cfg))(?=$|[\s),;])/i;

export function isOtherMemorySummaryCheck(check: DoctorCheck): boolean {
  return check.id === OTHER_MEMORY_ID;
}

export function isOtherMemoryFindingCheck(check: DoctorCheck): boolean {
  return check.id.startsWith(OTHER_MEMORY_PREFIX);
}

export function isOtherMemoryCheckId(checkId: string): boolean {
  return checkId === OTHER_MEMORY_ID || checkId.startsWith(OTHER_MEMORY_PREFIX);
}

function cleanValue(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw
    .trim()
    .replace(/^["'`«]+/, "")
    .replace(/["'`».,;:]+$/, "")
    .trim();
  return trimmed.length > 0 ? trimmed : null;
}

function detectClientInText(text: string): string | null {
  const normalized = text.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (normalized in AI_CLIENT_LABELS) {
    return formatAiClientName(normalized);
  }
  for (const { pattern, canonical } of KNOWN_CLIENT_TOKENS) {
    if (pattern.test(text)) {
      return formatAiClientName(canonical);
    }
  }
  return null;
}

function looksLikePath(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("~/") ||
    trimmed.startsWith("~\\") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../") ||
    /^[A-Za-z]:[/\\]/.test(trimmed) ||
    /^%[A-Za-z0-9_]+%[/\\]/.test(trimmed) ||
    /^\$HOME[/\\]/.test(trimmed)
  ) {
    return true;
  }
  return (trimmed.includes("/") || trimmed.includes("\\")) && FILE_EXT_RE.test(trimmed);
}

function detectEntryKind(text: string): MemorySystemEntryKind {
  const lower = text.toLowerCase();
  if (/\bplugin|enabledplugins|enabled_plugins|extension\b/.test(lower)) {
    return "plugin";
  }
  if (/\bmcp|server|mcpservers|mcp_servers\b/.test(lower)) {
    return "server";
  }
  return "entry";
}

function tryParseJsonDetail(
  detail: string,
): {
  client: string | null;
  file: string | null;
  entry: string | null;
  entryKind: MemorySystemEntryKind;
} | null {
  const trimmed = detail.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    const pick = (...keys: string[]): string | null => {
      for (const k of keys) {
        const val = obj[k];
        if (typeof val === "string" && val.trim().length > 0) {
          return val.trim();
        }
      }
      return null;
    };
    const rawClient = pick("client", "ai", "assistant", "client_name");
    const file = pick("file", "path", "config_path", "config_file");
    const pluginVal = pick("plugin", "extension");
    const serverVal = pick("server", "mcp_server");
    const entryVal = pluginVal ?? serverVal ?? pick("entry", "name", "system");
    const rawKind = pick("kind", "type");
    const entryKind: MemorySystemEntryKind = pluginVal
      ? "plugin"
      : serverVal
        ? "server"
        : rawKind
          ? detectEntryKind(rawKind)
          : "entry";
    return {
      client: rawClient ? formatAiClientName(rawClient) : null,
      file,
      entry: entryVal,
      entryKind,
    };
  } catch {
    return null;
  }
}

function extractFromCheckId(checkId: string): {
  client: string | null;
  entry: string | null;
  entryKind: MemorySystemEntryKind;
} {
  if (!checkId.startsWith(OTHER_MEMORY_PREFIX)) {
    return { client: null, entry: null, entryKind: "entry" };
  }
  const rest = checkId.slice(OTHER_MEMORY_PREFIX.length);
  const parts = rest.split(/[.:/]+/).filter((part) => part.trim().length > 0);
  let client: string | null = null;
  const remaining: string[] = [];

  for (const part of parts) {
    if (!client) {
      const matched = detectClientInText(part);
      if (matched) {
        client = matched;
        continue;
      }
    }
    const lower = part.toLowerCase();
    if (GENERIC_ID_SEGMENTS.has(lower)) continue;
    if (/^\d+$/.test(part)) continue;
    remaining.push(part);
  }

  return {
    client,
    entry: remaining.length > 0 ? remaining.join(".") : null,
    entryKind: detectEntryKind(rest),
  };
}

/**
 * Extracts structured `(AI, file, server/plugin)` metadata from an `other_memory_systems.<id>`
 * `DoctorCheck` regardless of how the backend formats `detail`, while keeping `rawDetail`
 * as a fallback if any field cannot be parsed cleanly.
 */
export function parseOtherMemoryFinding(check: DoctorCheck): ParsedMemorySystemFinding {
  const rawDetail = check.detail?.trim() ? check.detail.trim() : null;
  let client: string | null = null;
  let file: string | null = null;
  let entry: string | null = null;
  let entryKind: MemorySystemEntryKind = "entry";

  if (rawDetail) {
    entryKind = detectEntryKind(rawDetail);

    // 1. JSON payload in detail
    const jsonResult = tryParseJsonDetail(rawDetail);
    if (jsonResult) {
      client = jsonResult.client;
      file = jsonResult.file;
      entry = jsonResult.entry;
      if (jsonResult.entryKind !== "entry") {
        entryKind = jsonResult.entryKind;
      }
    } else {
      // 2. Explicit key=value / Key: value pairs
      const clientKv = /\b(?:client|ai|assistant|asistente|ia)\s*[:=]\s*([^|·;\n]+)/i.exec(
        rawDetail,
      );
      if (clientKv?.[1]) {
        const cleaned = cleanValue(clientKv[1]);
        if (cleaned) client = detectClientInText(cleaned) ?? formatAiClientName(cleaned);
      }

      const fileKv = /\b(?:file|path|config(?:_path|_file)?|archivo|ruta)\s*[:=]\s*([^|·;\n]+)/i.exec(
        rawDetail,
      );
      if (fileKv?.[1]) {
        file = cleanValue(fileKv[1]);
      }

      const pluginKv = /\b(?:plugin|extension|extensión)\s*[:=]\s*([^|·;\n]+)/i.exec(rawDetail);
      const serverKv =
        /\b(?:mcp_server|mcp|server|servidor|entry|entrada|system|sistema)\s*[:=]\s*([^|·;\n]+)/i.exec(
          rawDetail,
        );
      if (pluginKv?.[1]) {
        entry = cleanValue(pluginKv[1]);
        entryKind = "plugin";
      } else if (serverKv?.[1]) {
        entry = cleanValue(serverKv[1]);
        if (entryKind === "entry") {
          entryKind = detectEntryKind(serverKv[0]);
        }
      }

      // 3. Delimited segments (e.g. "Claude Code · ~/.claude.json · mem0" or "a | b | c")
      if (!client || !file || !entry) {
        const segments = rawDetail
          .split(/\s*(?:\||·|—|\n|;)\s*/)
          .map((s) => s.trim())
          .filter(Boolean);

        if (segments.length >= 2) {
          for (const segment of segments) {
            const stripped = segment
              .replace(
                /^(?:client|ai|assistant|asistente|ia|file|path|config|archivo|ruta|mcp\s+server|server|servidor|plugin|extension|entry|entrada)\s*[:=]\s*/i,
                "",
              )
              .trim();
            if (!stripped) continue;

            if (!file && looksLikePath(stripped)) {
              file = cleanValue(stripped);
              continue;
            }
            const segClient = detectClientInText(stripped);
            if (!client && segClient && stripped.length <= 28) {
              client = segClient;
              continue;
            }
            if (!entry && stripped !== file) {
              const cleaned = cleanValue(stripped);
              if (cleaned && cleaned !== client) {
                entry = cleaned;
                if (entryKind === "entry") {
                  entryKind = detectEntryKind(segment);
                }
              }
            }
          }
        }
      }

      // 4. Free-form sentence extraction (e.g. `Claude Code: MCP server "mem0" in ~/.claude.json`)
      if (!file) {
        const extMatch = PATH_WITH_EXT_RE.exec(rawDetail);
        if (extMatch?.[0]) {
          file = cleanValue(extMatch[0]);
        } else {
          const pathMatch = PATH_TOKEN_RE.exec(rawDetail);
          const matchedPath = pathMatch?.[1] ?? pathMatch?.[0];
          if (matchedPath) {
            file = cleanValue(matchedPath);
          }
        }
      }

      if (!client) {
        client = detectClientInText(rawDetail);
      }

      if (!entry) {
        // Quoted entry name
        const quoteMatch = /["'`«]([^"'`»\n]{1,120})["'`»]/.exec(rawDetail);
        if (quoteMatch?.[1]) {
          const candidate = cleanValue(quoteMatch[1]);
          if (candidate && candidate !== file && candidate !== client) {
            entry = candidate;
          }
        }
      }

      if (!entry) {
        // Dotted config key like mcpServers.mem0 / mcp_servers.memory / enabledPlugins.foo
        const dottedMatch =
          /\b(?:mcpServers|mcp_servers|enabledPlugins|enabled_plugins)\.([A-Za-z0-9_@/-]+)/i.exec(
            rawDetail,
          );
        if (dottedMatch?.[1]) {
          entry = cleanValue(dottedMatch[1]);
          entryKind = /plugin/i.test(dottedMatch[0]) ? "plugin" : "server";
        }
      }

      if (!entry) {
        // Parenthesized entry name (when not the client or file)
        const parenMatch = /\(([^()\n]{1,80})\)/.exec(rawDetail);
        if (parenMatch?.[1]) {
          const candidate = cleanValue(parenMatch[1]);
          if (
            candidate &&
            candidate !== file &&
            !looksLikePath(candidate) &&
            detectClientInText(candidate) === null
          ) {
            entry = candidate;
          }
        }
      }

      if (!entry && file) {
        // Leading text before " in <file>" or " @ <file>"
        const beforeFile = rawDetail.split(file)[0]?.trim() ?? "";
        const cleanedBefore = beforeFile
          .replace(/\b(?:in|at|en|from|de|@)\s*$/i, "")
          .replace(
            /^(?:claude[\s_-]+(?:desktop|code)|gemini[\s_-]+cli|codex[\s_-]+cli|(?:google[\s_-]+)?antigravity(?:[\s_-]+(?:cli|ide))?|agy|cursor|windsurf|cline)\s*[:-]\s*/i,
            "",
          )
          .replace(/^(?:mcp\s+server|server|plugin|entry|servidor|sistema)\s+/i, "")
          .trim();
        const candidate = cleanValue(cleanedBefore);
        if (candidate && candidate.length <= 80 && candidate !== client) {
          entry = candidate;
        }
      }
    }
  }

  // 5. Fallback / enrichment from check.id (`other_memory_systems.<...>`)
  const fromId = extractFromCheckId(check.id);
  if (!client && fromId.client) client = fromId.client;
  if (!entry && fromId.entry) entry = fromId.entry;
  if (entryKind === "entry" && fromId.entryKind !== "entry") {
    entryKind = fromId.entryKind;
  }

  // Show rawDetail alongside structured metadata if any of the 3 fields could not be parsed.
  const showRawDetail = Boolean(rawDetail && (!client || !file || !entry));

  return {
    client,
    file,
    entry,
    entryKind,
    rawDetail,
    showRawDetail,
  };
}
