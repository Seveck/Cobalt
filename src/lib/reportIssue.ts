/**
 * Bug reports go to the project's GitHub issue form (`.github/ISSUE_TEMPLATE/`); ideas go to
 * the "Ideas" category of GitHub Discussions, where others can vote on them. Nothing is sent by
 * Cobalt: the page opens in the browser and the person reviews it and submits it.
 */
import { backendCall } from "@/lib/backend";
import { copyToClipboard } from "@/lib/dialogs";
import { useUiStore } from "@/stores";

export type ReportKind = "bug" | "idea";

const ISSUES_URL = "https://github.com/Seveck/Cobalt/issues/new";
const BUG_TEMPLATE = "bug_report.yml";
/** New idea in the "Ideas" category of the repository's GitHub Discussions. */
export const IDEAS_URL = "https://github.com/Seveck/Cobalt/discussions/new?category=ideas";
/** Keeps the pre-filled link well under browser and GitHub URL limits. */
const MAX_ERROR_CHARS = 3000;

/** Replaces the user's home folder (it contains their account name) with `~`. */
export function redactPersonalPaths(text: string, dataDir?: string | null): string {
  let out = text;
  const home = dataDir?.replace(/[\\/]+\.cobalt[\\/]*$/, "");
  if (home && home.length > 3) {
    out = out.split(home).join("~");
  }
  return out
    .replace(/\/home\/[^/\s"']+/g, "~")
    .replace(/\/Users\/[^/\s"']+/g, "~")
    .replace(/[A-Za-z]:\\Users\\[^\\\s"']+/gi, "~");
}

function systemLine(): { version: string; system: string; dataDir: string | null } {
  const info = useUiStore.getState().appInfo;
  return {
    version: info?.version ?? "?",
    system: info ? `${info.os} · ${info.arch}` : navigator.userAgent,
    dataDir: info?.data_dir ?? null,
  };
}

/** The text "Copiar error" puts on the clipboard: the error plus version and system. */
export function errorReportText(message: string, details?: string | null): string {
  const { version, system, dataDir } = systemLine();
  const body = [message.trim(), details?.trim()].filter(Boolean).join("\n\n");
  return redactPersonalPaths(
    `${body}\n\nCobalt v${version} · ${system} · ${new Date().toISOString()}`,
    dataDir,
  );
}

export function copyErrorReport(message: string, details?: string | null): Promise<boolean> {
  return copyToClipboard(errorReportText(message, details));
}

export function issueUrl(kind: ReportKind, errorText?: string | null): string {
  if (kind === "idea") {
    return IDEAS_URL;
  }
  const { version, system, dataDir } = systemLine();
  const params = new URLSearchParams({ template: BUG_TEMPLATE, version, system });
  if (errorText) {
    const clean = redactPersonalPaths(errorText, dataDir);
    params.set(
      "error",
      clean.length > MAX_ERROR_CHARS ? `${clean.slice(0, MAX_ERROR_CHARS)}\n…` : clean,
    );
  }
  return `${ISSUES_URL}?${params.toString()}`;
}

/** Opens the pre-filled GitHub form in the system browser. */
export async function openIssueForm(kind: ReportKind, errorText?: string | null): Promise<void> {
  const url = issueUrl(kind, errorText);
  try {
    await backendCall("open_update_page", { url });
  } catch {
    window.open(url, "_blank", "noopener");
  }
}
