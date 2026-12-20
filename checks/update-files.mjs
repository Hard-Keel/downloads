// SPDX-License-Identifier: PolyForm-Shield-1.0.0
// Copyright 2026 Hard Keel (https://hardkeel.com)
// Checks every signed update file Hard Keel has out: both products, both channels. For each one it
// reads the live file, checks its fields and both signatures against the release keys, downloads the
// installer it names and compares size and SHA-256, and reads the version Windows will show for it.
// Then a few checks across the files: the two channels of a product agree, nothing newer sits unsigned
// on the downloads page, and the keys here match the keys in the apps' public code.
//
//   node update-files.mjs [--out <folder>] [--keep <folder>] [--only benthic|breakwater]
// Writes <out>/update-files.json. Exit code 1 when any rule fails. Changes nothing anywhere.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  CHANNELS, PRODUCTS, checkUpdateFile, compareVersions, downloadTo, fetchHops, isVersion, keyIdOf,
  productVersionIn, readUpdateFile, sameVersion, updateFileUrl,
} from "./lib/update-file.mjs";
import { RELEASE_KEYS } from "./lib/release-keys.mjs";

const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
const outDir = arg("out") || "out";
const keepDir = arg("keep");
const only = arg("only");
const API = "https://api.github.com/repos/Hard-Keel/downloads";
/** Tags on the downloads page: Benthic's are v1.2.3, Breakwater's breakwater-v1.2.3. */
export const tagVersion = (product, tag) => {
  const m = product === "benthic" ? /^v(\d+\.\d+\.\d+)$/.exec(tag) : /^breakwater-v(\d+\.\d+\.\d+)$/.exec(tag);
  return m ? m[1] : null;
};
/** How long a newer installer may sit on the downloads page before its missing update file is a failure. */
const UNSIGNED_GRACE_HOURS = 6;

async function api(path) {
  const headers = { accept: "application/vnd.github+json", "user-agent": "HardKeelReleaseCheck" };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  let r = await fetch(`${API}${path}`, { headers, signal: AbortSignal.timeout(30_000) });
  // The downloads page is public: a token that isn't accepted is dropped and the question asked again.
  if (r.status === 401 && headers.authorization) { delete headers.authorization; r = await fetch(`${API}${path}`, { headers, signal: AbortSignal.timeout(30_000) }); }
  if (!r.ok) throw new Error(`GitHub answered ${r.status} for ${path}`);
  return r.json();
}

/** Every release on the downloads page, newest first, as { tag, published, assets: [{ name, size, digest, url }] }. */
export async function listReleases() {
  const all = [];
  for (let page = 1; page <= 5; page++) {
    const batch = await api(`/releases?per_page=100&page=${page}`);
    for (const r of batch) {
      all.push({ tag: r.tag_name, draft: r.draft, prerelease: r.prerelease, published: r.published_at,
        assets: (r.assets || []).map((a) => ({ name: a.name, size: a.size, digest: a.digest || null, url: a.browser_download_url, updated: a.updated_at })) });
    }
    if (batch.length < 100) break;
  }
  return all;
}

async function checkOne(product, channel, releases, dir) {
  const name = `${product}-${channel}.json`;
  const url = updateFileUrl(product, channel);
  const item = { file: name, product, channel, url, checks: [], version: null, installer: null };
  const add = (id, title, ok, note = "") => item.checks.push({ id, title, ok, note });
  let m;
  try {
    const got = await readUpdateFile(url);
    m = got.json;
    add("read", "The update file is at its fixed address and reads as JSON", true, `${got.text.length} bytes`);
  } catch (e) {
    add("read", "The update file is at its fixed address and reads as JSON", false, String(e?.message || e));
    return item;
  }
  const res = checkUpdateFile(m, { product, channel, keys: RELEASE_KEYS });
  item.checks.push(...res.checks);
  item.version = isVersion(m?.version) ? m.version : null;
  item.released = typeof m?.released === "string" ? m.released : null;
  item.keyId = m?.sig?.keyId || null;
  if (!res.release) return item;

  // The installer itself, byte for byte.
  const exe = join(dir, `${product}-${channel}-${res.release.version}.exe`);
  try {
    const got = await downloadTo(res.release.url, exe, { limit: res.release.size + 1 });
    item.installer = { url: res.release.url, size: got.size, sha256: got.sha256, path: keepDir ? exe : null };
    add("installer-size", "The installer on the downloads page is the size that was signed", got.size === res.release.size, `${got.size} bytes, signed ${res.release.size}`);
    add("installer-hash", "The installer on the downloads page has the SHA-256 that was signed", got.sha256 === res.release.sha256, got.sha256);
    const shown = productVersionIn(readFileSync(exe));
    add("installer-version", "The installer carries the version the update file names", sameVersion(shown, res.release.version), shown ? `Windows shows ${shown}` : "no version found in the file");
  } catch (e) {
    add("installer-hash", "The installer on the downloads page has the SHA-256 that was signed", false, `download failed: ${e?.message || e}`);
  } finally {
    if (!keepDir) rmSync(exe, { force: true });
  }

  // The same file as GitHub lists it, where GitHub gives its own hash.
  if (!releases) {
    add("listed", "The installer is listed on its release page under the tag for that version", null, "skipped: the downloads page couldn't be listed");
    return item;
  }
  const tail = res.release.url.split("/releases/download/")[1] || "";
  const [tag, asset] = tail.split("/");
  const rel = releases.find((r) => r.tag === tag);
  const listed = rel?.assets.find((a) => a.name === asset);
  add("listed", "The installer is listed on its release page under the tag for that version", !!listed && tagVersion(product, tag) === res.release.version, listed ? `${tag} / ${asset}` : `${tag} / ${asset} not found`);
  if (listed?.digest) add("github-hash", "GitHub's own SHA-256 for the file agrees", listed.digest === `sha256:${res.release.sha256}`, listed.digest);

  // Nothing newer sitting unsigned for long: a release whose update file never went up.
  const newer = releases.filter((r) => !r.draft && tagVersion(product, r.tag) && compareVersions(tagVersion(product, r.tag), res.release.version) === 1);
  const stale = newer.filter((r) => Date.now() - Date.parse(r.published) > UNSIGNED_GRACE_HOURS * 3_600_000);
  add("newest", "The update file names the newest version on the downloads page", stale.length === 0,
    newer.length ? `${newer.map((r) => r.tag).join(", ")} is newer${stale.length ? ` and has been out more than ${UNSIGNED_GRACE_HOURS} hours` : ", published recently"}` : "nothing newer is out");
  return item;
}

/** The release keys in the apps' public code, so a key added there is noticed here. */
async function keysInPublicCode() {
  const r = await fetch("https://raw.githubusercontent.com/Hard-Keel/breakwater/main/engine/release-keys.mjs", { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`status ${r.status}`);
  const text = await r.text();
  const keys = [];
  for (const m of text.matchAll(/ed25519:\s*"([A-Za-z0-9+/=]+)"\s*,\s*mldsa65:\s*"([A-Za-z0-9+/=]+)"/g)) keys.push(keyIdOf({ ed25519: m[1], mldsa65: m[2] }));
  return keys.filter(Boolean);
}

export async function run() {
  mkdirSync(outDir, { recursive: true });
  const dir = keepDir || join(tmpdir(), `hk-update-files-${process.pid}`);
  mkdirSync(dir, { recursive: true });
  const started = new Date().toISOString();
  let releases = null;
  const across = [];
  try { releases = await listReleases(); } catch (e) { across.push({ id: "releases", title: "The downloads page can be listed", ok: null, note: `skipped: ${e?.message || e}. The signatures and hashes don't depend on it` }); }
  const files = [];
  for (const product of Object.keys(PRODUCTS)) {
    if (only && only !== product) continue;
    for (const channel of CHANNELS) files.push(await checkOne(product, channel, releases, dir));
  }
  for (const product of Object.keys(PRODUCTS)) {
    const mine = files.filter((f) => f.product === product && f.version);
    if (mine.length === 2) across.push({ id: `channels-${product}`, title: `${PRODUCTS[product]}: the copy for the whole computer and the copy for one person are at the same version`, ok: mine[0].version === mine[1].version, note: mine.map((f) => `${f.channel} ${f.version}`).join(", ") });
  }
  try {
    const pub = await keysInPublicCode();
    const mine = RELEASE_KEYS.map(keyIdOf);
    const used = [...new Set(files.map((f) => f.keyId).filter(Boolean))];
    across.push({ id: "keys-in-apps", title: "Every update file is signed with a key the apps' public code trusts", ok: pub.length > 0 && used.every((k) => pub.includes(k)), note: `apps trust ${pub.join(", ") || "none found"}; files use ${used.join(", ") || "none"}` });
    across.push({ id: "keys-match", title: "The keys these checks trust are the keys in the apps' public code", ok: pub.length === mine.length && pub.every((k) => mine.includes(k)), note: `checks trust ${mine.join(", ")}` });
  } catch (e) {
    across.push({ id: "keys-in-apps", title: "Every update file is signed with a key the apps' public code trusts", ok: null, note: `skipped: the public code couldn't be read (${e?.message || e})` });
  }
  if (!keepDir) rmSync(dir, { recursive: true, force: true });
  const failed = [...files.flatMap((f) => f.checks), ...across].filter((c) => c.ok === false).length;
  const result = { kind: "update-files", started, finished: new Date().toISOString(), node: process.version, ok: failed === 0, failed, files, across };
  writeFileSync(join(outDir, "update-files.json"), JSON.stringify(result, null, 2));
  return result;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop())) {
  const r = await run();
  for (const f of r.files) {
    console.log(`\n${f.file}${f.version ? ` (version ${f.version})` : ""}`);
    for (const c of f.checks) console.log(`  ${c.ok === null ? "skip" : c.ok ? "pass" : "FAIL"}  ${c.title}${c.note ? `  [${c.note}]` : ""}`);
  }
  console.log("\nAcross the files");
  for (const c of r.across) console.log(`  ${c.ok === null ? "skip" : c.ok ? "pass" : "FAIL"}  ${c.title}${c.note ? `  [${c.note}]` : ""}`);
  console.log(`\n${r.ok ? "All update files check out." : `${r.failed} rule(s) failed.`}`);
  process.exit(r.ok ? 0 : 1);
}
