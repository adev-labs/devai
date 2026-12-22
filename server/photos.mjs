#!/usr/bin/env node
// photos: quality stock photos with a license for sites, articles and mockups.
// Sources: Pexels (PEXELS_API_KEY) → Unsplash (UNSPLASH_ACCESS_KEY). The keys are free and entered by the board:
// devai secret request PEXELS_API_KEY --why … --how "pexels.com/api" (see devai-media). Without a key it refuses.
//   photos "coffee shop interior" [-n 6] [--orientation landscape|portrait|square] [--only pexels|unsplash]
//   photos "…" --download ./assets/img   download (names: <source>-<id>.jpg) and write CREDITS.md next to them
// Always credit the author and license where a photo is used (CREDITS.md, a caption, an About page).

import { mkdirSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
let n = 6, orientation = null, only = null, download = null;
const words = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "-n") n = Math.max(1, Math.min(30, Number(args[++i]) || 6));
  else if (a === "--orientation") orientation = args[++i];
  else if (a === "--only") only = args[++i];
  else if (a === "--download") download = args[++i];
  else if (a === "-h" || a === "--help") usage(0);
  else words.push(a);
}
const query = words.join(" ").trim();
if (!query) usage(2);
function usage(code) {
  console.error('usage: photos "query" [-n 6] [--orientation landscape|portrait|square] [--only pexels|unsplash] [--download DIR]');
  process.exit(code);
}

const UA = "DevAI/1.0";
async function json(url, headers = {}) {
  const res = await fetch(url, { headers: { "user-agent": UA, ...headers }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const sources = {
  async pexels() {
    const key = process.env.PEXELS_API_KEY;
    if (!key) throw new Error("missing PEXELS_API_KEY");
    const q = new URLSearchParams({ query, per_page: String(n) });
    if (orientation) q.set("orientation", orientation);
    const d = await json(`https://api.pexels.com/v1/search?${q}`, { authorization: key });
    return d.photos.map((p) => ({ source: "pexels", id: String(p.id), url: p.src.large2x ?? p.src.large, page: p.url, author: p.photographer, license: "Pexels License (free, attribution appreciated)", w: p.width, h: p.height, alt: p.alt }));
  },
  async unsplash() {
    const key = process.env.UNSPLASH_ACCESS_KEY;
    if (!key) throw new Error("missing UNSPLASH_ACCESS_KEY");
    const q = new URLSearchParams({ query, per_page: String(n) });
    if (orientation) q.set("orientation", orientation === "square" ? "squarish" : orientation);
    const d = await json(`https://api.unsplash.com/search/photos?${q}`, { authorization: `Client-ID ${key}` });
    return d.results.map((p) => ({ source: "unsplash", id: p.id, url: `${p.urls.raw}&w=1600&q=80`, page: p.links.html, author: p.user.name, license: "Unsplash License (free, credit the author)", w: p.width, h: p.height, alt: p.alt_description }));
  },
};

const order = only ? [only] : ["pexels", "unsplash"];
let found = [], used = null;
const skipped = [];
for (const s of order) {
  if (!sources[s]) { console.error(`photos: unknown source ${s}`); process.exit(2); }
  try {
    found = await sources[s]();
    if (found.length) { used = s; break; }
    skipped.push(`${s}: nothing found`);
  } catch (e) { skipped.push(`${s}: ${e.message}`); }
}
if (!used) {
  const noKeys = skipped.every((x) => x.includes("missing "));
  console.error(noKeys
    ? 'photos: no Pexels/Unsplash key. Ask the board: devai secret request PEXELS_API_KEY --why "photos for …" --how "pexels.com/api, a free key"'
    : `photos: nothing found (${skipped.join("; ")})`);
  process.exit(1);
}
console.log(`[photos] source: ${used}${skipped.length ? ` (skipped: ${skipped.join("; ")})` : ""}`);

for (const [i, p] of found.entries()) console.log(`\n${i + 1}. ${p.alt || "(no description)"}\n   ${p.url}\n   ${p.w}×${p.h} · ${p.author} · ${p.license}\n   ${p.page}`);

if (download) {
  mkdirSync(download, { recursive: true });
  const credits = join(download, "CREDITS.md");
  if (!existsSync(credits)) writeFileSync(credits, "# Photos: authors and licenses\n\n");
  for (const p of found) {
    const res = await fetch(p.url, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(60_000) }).catch(() => null);
    if (!res?.ok) { console.error(`not downloaded: ${p.url}`); continue; }
    const ext = (res.headers.get("content-type") ?? "").includes("png") ? "png" : "jpg";
    const name = `${p.source}-${p.id}.${ext}`;
    writeFileSync(join(download, name), Buffer.from(await res.arrayBuffer()));
    appendFileSync(credits, `- \`${name}\` — ${p.author}, ${p.license}, ${p.page}\n`);
  }
  console.log(`\nDownloaded to ${download}; authors and licenses in ${credits}`);
}
