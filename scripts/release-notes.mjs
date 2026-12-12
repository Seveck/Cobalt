#!/usr/bin/env node
// Prints the GitHub release body for a version from src/data/changelog.json (the single source
// of release notes, also shown in the app's What's new window and on the website).
// Usage: node scripts/release-notes.mjs [version]   (default: src-tauri/tauri.conf.json)
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const version =
  process.argv[2] ??
  JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8")).version;
const { releases } = JSON.parse(readFileSync(join(root, "src/data/changelog.json"), "utf8"));
const release = releases.find((r) => r.version === version);

const downloads = [
  "**Descargas / Downloads:** https://seveck.github.io/Cobalt/",
  "",
  "- Windows: `-setup.exe`",
  "- macOS (Apple Silicon): `.dmg`",
  "- Linux: `.AppImage`, `.deb` o/or `.rpm`",
];

const section = (title, items) =>
  items?.length ? [`### ${title}`, "", ...items.map((item) => `- ${item}`), ""] : [];

const body = release
  ? [
      "## Novedades",
      "",
      ...section("Nuevo", release.new?.es),
      ...section("Corregido", release.fixed?.es),
      "## What's new",
      "",
      ...section("New", release.new?.en),
      ...section("Fixed", release.fixed?.en),
      ...downloads,
    ]
  : downloads;

if (!release) {
  console.error(`release-notes: no entry for ${version} in src/data/changelog.json`);
}
process.stdout.write(`${body.join("\n")}\n`);
