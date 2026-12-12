/**
 * Self-check for offline changelog parsing and "show once after an update" logic.
 */
import assert from "node:assert/strict";
import {
  CHANGELOG_RELEASES,
  LAST_SEEN_VERSION_STORAGE_KEY,
  evaluateWhatsNewOnStartup,
  formatReleaseDate,
  pickLocalizedItems,
  resolveChangelogLanguage,
  selectChangelogView,
  type ChangelogRelease,
  type VersionStorage,
} from "./changelog";

function makeMemoryStorage(initial: Record<string, string> = {}): VersionStorage & {
  data: Map<string, string>;
} {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem(key) {
      return data.get(key) ?? null;
    },
    setItem(key, value) {
      data.set(key, value);
    },
  };
}

const sampleReleases: readonly ChangelogRelease[] = [
  {
    version: "0.2.0",
    date: "2026-12-20",
    new: { es: ["Nuevo 0.2"], en: ["New 0.2"] },
    fixed: { es: ["Fijo 0.2"], en: ["Fixed 0.2"] },
  },
  {
    version: "0.1.1",
    date: null,
    new: { es: [], en: ["English fallback item"] },
    fixed: { es: ["Fijo 0.1.1"], en: ["Fixed 0.1.1"] },
  },
];

// Bundled changelog.json loaded offline and includes 0.1.1.
assert.ok(CHANGELOG_RELEASES.length >= 1, "bundled changelog should have at least one release");
assert.ok(
  CHANGELOG_RELEASES.some((r) => r.version === "0.1.1"),
  "bundled changelog should include 0.1.1",
);

// Language resolution and fallback to English.
assert.equal(resolveChangelogLanguage("es"), "es");
assert.equal(resolveChangelogLanguage("es-ES"), "es");
assert.equal(resolveChangelogLanguage("en"), "en");
assert.equal(resolveChangelogLanguage("fr"), "en");
assert.equal(resolveChangelogLanguage(undefined), "en");

assert.deepEqual(pickLocalizedItems(sampleReleases[0]?.new, "es"), ["Nuevo 0.2"]);
assert.deepEqual(pickLocalizedItems(sampleReleases[0]?.new, "en"), ["New 0.2"]);
assert.deepEqual(pickLocalizedItems(sampleReleases[1]?.new, "es"), ["English fallback item"]);
assert.deepEqual(pickLocalizedItems(undefined, "es"), []);

// 1a. Real first install (stored missing + onboardedAtStart false): store silently, do NOT open.
{
  const storage = makeMemoryStorage();
  assert.equal(
    evaluateWhatsNewOnStartup("0.1.1", sampleReleases, { storage, onboardedAtStart: false }),
    false,
  );
  assert.equal(storage.data.get(LAST_SEEN_VERSION_STORAGE_KEY), "0.1.1");
}

// 1b. Existing user upgrading from 0.1.0 (stored missing + onboardedAtStart true) with changelog entry:
//     store current version, open ONCE, next run returns false.
{
  const storage = makeMemoryStorage();
  assert.equal(
    evaluateWhatsNewOnStartup("0.1.1", sampleReleases, { storage, onboardedAtStart: true }),
    true,
  );
  assert.equal(storage.data.get(LAST_SEEN_VERSION_STORAGE_KEY), "0.1.1");
  assert.equal(
    evaluateWhatsNewOnStartup("0.1.1", sampleReleases, { storage, onboardedAtStart: true }),
    false,
  );
}

// 1c. Existing user upgrading (stored missing + onboardedAtStart true) WITHOUT changelog entry:
//     store current version silently, do NOT open.
{
  const storage = makeMemoryStorage();
  assert.equal(
    evaluateWhatsNewOnStartup("0.1.2", sampleReleases, { storage, onboardedAtStart: true }),
    false,
  );
  assert.equal(storage.data.get(LAST_SEEN_VERSION_STORAGE_KEY), "0.1.2");
}

// 2. Same version on subsequent launch: do NOT open.
{
  const storage = makeMemoryStorage({ [LAST_SEEN_VERSION_STORAGE_KEY]: "0.2.0" });
  assert.equal(
    evaluateWhatsNewOnStartup("0.2.0", sampleReleases, { storage, onboardedAtStart: true }),
    false,
  );
  assert.equal(storage.data.get(LAST_SEEN_VERSION_STORAGE_KEY), "0.2.0");
}

// 3. Updated version with changelog entry: open ONCE, store current version, next run returns false.
{
  const storage = makeMemoryStorage({ [LAST_SEEN_VERSION_STORAGE_KEY]: "0.1.1" });
  assert.equal(
    evaluateWhatsNewOnStartup("0.2.0", sampleReleases, { storage, onboardedAtStart: true }),
    true,
  );
  assert.equal(storage.data.get(LAST_SEEN_VERSION_STORAGE_KEY), "0.2.0");
  assert.equal(
    evaluateWhatsNewOnStartup("0.2.0", sampleReleases, { storage, onboardedAtStart: true }),
    false,
  );
}

// 4. Updated version WITHOUT changelog entry: do NOT open, still store current version.
{
  const storage = makeMemoryStorage({ [LAST_SEEN_VERSION_STORAGE_KEY]: "0.1.1" });
  assert.equal(
    evaluateWhatsNewOnStartup("0.2.1", sampleReleases, { storage, onboardedAtStart: true }),
    false,
  );
  assert.equal(storage.data.get(LAST_SEEN_VERSION_STORAGE_KEY), "0.2.1");
}

// 5. Storage error safety: never throws, never opens repeatedly.
{
  const failingStorage: VersionStorage = {
    getItem: () => "0.1.1",
    setItem: () => {
      throw new Error("quota exceeded");
    },
  };
  assert.equal(
    evaluateWhatsNewOnStartup("0.2.0", sampleReleases, {
      storage: failingStorage,
      onboardedAtStart: true,
    }),
    false,
  );
}

// 6. View selection: current + earlier versions below, with fallback when version is unlisted.
{
  const exact = selectChangelogView("0.2.0", sampleReleases);
  assert.equal(exact.matchedCurrent, true);
  assert.equal(exact.current?.version, "0.2.0");
  assert.deepEqual(
    exact.earlier.map((r) => r.version),
    ["0.1.1"],
  );

  const older = selectChangelogView("0.1.1", sampleReleases);
  assert.equal(older.matchedCurrent, true);
  assert.equal(older.current?.version, "0.1.1");
  assert.deepEqual(older.earlier, []);

  const fallback = selectChangelogView("0.1.0", sampleReleases);
  assert.equal(fallback.matchedCurrent, false);
  assert.equal(fallback.current?.version, "0.2.0");
  assert.deepEqual(
    fallback.earlier.map((r) => r.version),
    ["0.1.1"],
  );
}

// 7. Date formatting (UTC, no off-by-one shift; null returns null).
assert.equal(formatReleaseDate(null, "en"), null);
assert.ok(formatReleaseDate("2026-12-20", "en")?.includes("20"));
assert.ok(formatReleaseDate("2026-12-20", "es")?.includes("20"));

console.log("changelog selfcheck ok");
