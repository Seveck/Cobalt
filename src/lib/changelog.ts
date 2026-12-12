/**
 * Offline release notes loader and "show once after an update" state helper.
 * Reads exclusively from the bundled `src/data/changelog.json` (never from the network).
 */
import rawChangelog from "@/data/changelog.json";

export const LAST_SEEN_VERSION_STORAGE_KEY = "cobalt.lastSeenVersion";

export type ChangelogLanguage = "es" | "en";

export interface ChangelogLocalizedList {
  readonly es?: readonly string[];
  readonly en?: readonly string[];
}

export interface ChangelogRelease {
  readonly version: string;
  readonly date: string | null;
  readonly new?: ChangelogLocalizedList;
  readonly fixed?: ChangelogLocalizedList;
}

interface RawChangelogFile {
  readonly releases?: readonly ChangelogRelease[];
}

export const CHANGELOG_RELEASES: readonly ChangelogRelease[] = Array.isArray(
  (rawChangelog as RawChangelogFile).releases,
)
  ? ((rawChangelog as RawChangelogFile).releases ?? [])
  : [];

/** Maps an i18next language code to supported changelog languages (`es` or `en`, fallback `en`). */
export function resolveChangelogLanguage(language: string | undefined): ChangelogLanguage {
  if (language?.toLowerCase().startsWith("es")) {
    return "es";
  }
  return "en";
}

/** Picks localized bullet items for `lang`, falling back to `en` when missing or empty. */
export function pickLocalizedItems(
  list: ChangelogLocalizedList | undefined,
  lang: ChangelogLanguage,
): readonly string[] {
  if (!list) return [];
  const primary = list[lang];
  if (primary && primary.length > 0) return primary;
  if (lang !== "en" && list.en && list.en.length > 0) return list.en;
  return [];
}

/** Finds the changelog entry matching an exact version string. */
export function findChangelogRelease(
  version: string | null | undefined,
  releases: readonly ChangelogRelease[] = CHANGELOG_RELEASES,
): ChangelogRelease | undefined {
  const trimmed = version?.trim();
  if (!trimmed) return undefined;
  return releases.find((release) => release.version === trimmed);
}

export interface ChangelogViewSelection {
  /** Primary release to highlight at the top (current version, or newest entry as fallback). */
  readonly current: ChangelogRelease | null;
  /** Earlier releases shown below the primary entry (newest first). */
  readonly earlier: readonly ChangelogRelease[];
  /** Whether `current` matched `currentVersion` directly. */
  readonly matchedCurrent: boolean;
}

/**
 * Selects the primary release and earlier releases to display in the What's new dialog.
 * When `currentVersion` has an entry, that entry is primary and entries after it are earlier.
 * Otherwise, falls back to the newest bundled entry so Help -> What's new always shows notes.
 */
export function selectChangelogView(
  currentVersion: string | null | undefined,
  releases: readonly ChangelogRelease[] = CHANGELOG_RELEASES,
): ChangelogViewSelection {
  if (releases.length === 0) {
    return { current: null, earlier: [], matchedCurrent: false };
  }
  const trimmed = currentVersion?.trim();
  if (trimmed) {
    const idx = releases.findIndex((release) => release.version === trimmed);
    if (idx !== -1) {
      return {
        current: releases[idx] ?? null,
        earlier: releases.slice(idx + 1),
        matchedCurrent: true,
      };
    }
  }
  return {
    current: releases[0] ?? null,
    earlier: releases.slice(1),
    matchedCurrent: false,
  };
}

/** Formats an optional ISO date (`YYYY-MM-DD`) in UTC to avoid timezone day shifts. */
export function formatReleaseDate(
  date: string | null | undefined,
  lang: ChangelogLanguage,
): string | null {
  const trimmed = date?.trim();
  if (!trimmed) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return trimmed;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (Number.isNaN(utc.getTime())) return trimmed;
  try {
    return new Intl.DateTimeFormat(lang === "es" ? "es-ES" : "en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    }).format(utc);
  } catch {
    return trimmed;
  }
}

export type VersionStorage = Pick<Storage, "getItem" | "setItem">;

function getDefaultStorage(): VersionStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export interface EvaluateWhatsNewOptions {
  /**
   * Whether onboarding was already completed at app start.
   * Distinguishes existing users upgrading from versions before `cobalt.lastSeenVersion`
   * existed (e.g. 0.1.0 -> 0.1.1) from genuine first installs.
   */
  readonly onboardedAtStart?: boolean;
  readonly storage?: VersionStorage | null;
}

/**
 * Checks whether the What's new window should open automatically after an update, and always
 * persists `currentVersion` to `cobalt.lastSeenVersion`.
 *
 * - Stored missing + `onboardedAtStart: false` (real first install): stores silently, returns `false`.
 * - Stored missing + `onboardedAtStart: true` (existing user upgrading from before this feature):
 *   stores `currentVersion`, returns `true` iff the changelog has an entry for `currentVersion`.
 * - Same version as stored: returns `false`.
 * - Stored differs and changelog has an entry for `currentVersion`: stores it and returns `true`.
 * - Stored differs and changelog has no entry: stores it silently and returns `false`.
 */
export function evaluateWhatsNewOnStartup(
  currentVersion: string | null | undefined,
  releases: readonly ChangelogRelease[] = CHANGELOG_RELEASES,
  options: EvaluateWhatsNewOptions = {},
): boolean {
  const storage = options.storage === undefined ? getDefaultStorage() : options.storage;
  const onboardedAtStart = options.onboardedAtStart ?? false;
  const version = currentVersion?.trim();
  if (!version || !storage) return false;

  let stored: string | null;
  try {
    stored = storage.getItem(LAST_SEEN_VERSION_STORAGE_KEY);
  } catch {
    return false;
  }

  if (stored === version) {
    return false;
  }

  const hasStoredVersion = stored !== null && stored.trim().length > 0;
  const hasEntryForCurrent = findChangelogRelease(version, releases) !== undefined;
  const shouldOpen = (hasStoredVersion || onboardedAtStart) && hasEntryForCurrent;

  try {
    storage.setItem(LAST_SEEN_VERSION_STORAGE_KEY, version);
  } catch {
    // If we cannot record that this version was seen, avoid popping up on every launch.
    return false;
  }

  return shouldOpen;
}
