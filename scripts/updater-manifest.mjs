#!/usr/bin/env node
// Points the updater manifest (latest.json) at the public download links of a release.
//
// tauri-action writes api.github.com asset links. GitHub allows 60 of those per hour and network
// address without an account, so updates could fail for people who share an address. The links of
// the release page have no such limit.
//
//   node scripts/updater-manifest.mjs latest.json assets.json https://github.com/<repo>/releases/download/<tag>
//
// `assets.json` is the release's asset list from the GitHub API. Rewrites latest.json in place;
// stops without writing when a link matches no asset or an entry has no signature.
import { readFileSync, writeFileSync } from "node:fs";

const [manifestPath, assetsPath, base] = process.argv.slice(2);
if (!manifestPath || !assetsPath || !base) {
  console.error("usage: updater-manifest.mjs <latest.json> <assets.json> <download base url>");
  process.exit(2);
}

const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const assets = JSON.parse(readFileSync(assetsPath, "utf8"));
const nameById = new Map(assets.map((asset) => [String(asset.id), asset.name]));
const names = new Set(nameById.values());

const problems = [];
for (const [platform, entry] of Object.entries(manifest.platforms ?? {})) {
  const id = /^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/releases\/assets\/(\d+)$/.exec(entry.url)?.[1];
  const name = id ? nameById.get(id) : decodeURIComponent(entry.url.split("/").pop() ?? "");
  if (!name || !names.has(name)) problems.push(`${platform}: no asset for ${entry.url}`);
  else entry.url = `${base}/${encodeURIComponent(name)}`;
  if (!entry.signature?.trim()) problems.push(`${platform}: no signature`);
}
if (Object.keys(manifest.platforms ?? {}).length === 0) problems.push("no platforms");

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
for (const [platform, { url }] of Object.entries(manifest.platforms)) console.log(`${platform} ${url}`);
