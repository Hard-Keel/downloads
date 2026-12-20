// SPDX-License-Identifier: PolyForm-Shield-1.0.0
// Copyright 2026 Hard Keel (https://hardkeel.com)
// Checks one signed update file the way an installed Hard Keel app does before it installs anything,
// written separately from the apps so a mistake in one doesn't hide in the other.
//
// A signed update file is small: it names a product, a channel, a version and one installer, with the
// installer's size and SHA-256, and carries two signatures over those fields: Ed25519 and ML-DSA-65.
// An app installs only when both signatures match a release key built into it, the installer comes
// from Hard Keel's own downloads on GitHub, and the bytes match the size and hash that were signed.
//
// Every rule here gives its own line in the report, pass or fail, so a failure says which rule broke.
import { createHash, createPublicKey, verify as nodeVerify } from "node:crypto";
import { createReadStream, createWriteStream, mkdirSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

export const FORMAT = "hk-release-1";
/** The signed fields, in the order they're signed. */
export const FIELDS = Object.freeze(["format", "product", "channel", "version", "url", "size", "sha256", "released"]);
export const PRODUCTS = Object.freeze({ benthic: "Benthic", breakwater: "Breakwater" });
/** "windows" is the copy for one person; "windows-machine" the copy for the whole computer. */
export const CHANNELS = Object.freeze(["windows", "windows-machine"]);
export const updateFileUrl = (product, channel) => `https://github.com/Hard-Keel/downloads/releases/download/updates/${product}-${channel}.json`;

const INSTALLER_PATH = "/Hard-Keel/downloads/releases/download/";
const MAX_INSTALLER = 400 * 1024 * 1024;
export const MAX_UPDATE_FILE = 65_291;
const VERSION_RE = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/;
/** How far ahead of this machine's clock a release date may be before it counts as wrong. */
const CLOCK_SLACK_MS = 86_400_000;

export const isVersion = (v) => typeof v === "string" && VERSION_RE.test(v);
/** -1, 0 or 1; null when either isn't a version. */
export function compareVersions(a, b) {
  const x = VERSION_RE.exec(a), y = VERSION_RE.exec(b);
  if (!x || !y) return null;
  for (let i = 1; i <= 3; i++) if (Number(x[i]) !== Number(y[i])) return Number(x[i]) > Number(y[i]) ? 1 : -1;
  return 0;
}

/** The exact bytes the two signatures are made over. */
export function signedBytes(m) {
  return new TextEncoder().encode(`${FORMAT}\n${JSON.stringify(FIELDS.map((k) => m[k]))}`);
}

const b64 = (s) => (typeof s === "string" && /^[A-Za-z0-9+/]+={0,2}$/.test(s) ? Buffer.from(s, "base64") : null);

/** A release key's short id: the first 16 hex of SHA-256 over both public halves. */
export function keyIdOf(key) {
  const ed = b64(key?.ed25519), pq = b64(key?.mldsa65);
  if (ed?.length !== 32 || pq?.length !== 1952) return null;
  return createHash("sha256").update(ed).update(pq).digest("hex").slice(0, 16);
}

/** May an installer come from this address? Only a release download in Hard-Keel/downloads. */
export function allowedInstallerUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return false; }
  return u.protocol === "https:" && u.hostname === "github.com" && !u.port && !u.username && !u.password
    && !u.search && !u.hash && u.pathname.startsWith(INSTALLER_PATH) && !u.pathname.includes("..")
    && /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\.exe$/.test(u.pathname.slice(INSTALLER_PATH.length));
}
/** GitHub answers a release download with a redirect to its own file servers. Those, and nothing else. */
export function allowedHop(raw) {
  let u;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== "https:" || u.port || u.username || u.password) return false;
  return u.hostname === "github.com" || u.hostname.endsWith(".githubusercontent.com");
}

/** GET with every redirect followed by hand and checked. */
export async function fetchHops(url, { fetchImpl = fetch, timeoutMs = 30_000, accept = "*/*" } = {}) {
  let at = url;
  for (let i = 0; i < 6; i++) {
    if (!allowedHop(at)) throw new Error(`a hop left GitHub: ${new URL(at).hostname}`);
    const r = await fetchImpl(at, { headers: { "user-agent": "HardKeelReleaseCheck", accept }, redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
    if ([301, 302, 303, 307, 308].includes(r.status)) {
      const next = r.headers.get("location");
      if (!next) throw new Error("a redirect with no address");
      at = new URL(next, at).href;
      continue;
    }
    if (!r.ok) throw new Error(`status ${r.status}`);
    return r;
  }
  throw new Error("too many redirects");
}

/** ML-DSA-65 with the same library the apps use. */
function pqVerifyNoble(sig, msg, pub) {
  return ml_dsa65.verify(new Uint8Array(sig), msg, new Uint8Array(pub));
}
/**
 * ML-DSA-65 a second time with Node's own OpenSSL, where this Node has it. Two libraries written by
 * different people agreeing is stronger than one. Returns true, false, or null when this Node can't.
 */
export function pqVerifyNative(sig, msg, pub) {
  try {
    // SubjectPublicKeyInfo for id-ml-dsa-65 (2.16.840.1.101.3.4.3.18) around the 1952-byte key.
    const head = Buffer.from("308207b2300b0609608648016503040312038207a100", "hex");
    const key = createPublicKey({ key: Buffer.concat([head, pub]), format: "der", type: "spki" });
    return nodeVerify(null, msg, key, sig) === true;
  } catch { return null; }
}

/**
 * Every rule for one update file. Returns { ok, checks: [{ id, title, ok, note }], release }.
 * expect: { product, channel } from the file's own name. keys: the release keys to trust.
 * A check with ok === null was skipped, with the reason in its note; it doesn't fail the file.
 */
export function checkUpdateFile(m, { product, channel, keys, now = Date.now() }) {
  const checks = [];
  const add = (id, title, ok, note = "") => { checks.push({ id, title, ok, note }); return ok; };
  const obj = m && typeof m === "object" && !Array.isArray(m);
  add("shape", "It is a Hard Keel update file", obj && m.format === FORMAT, obj ? `format ${JSON.stringify(m.format)}` : "not an object");
  if (!obj) return { ok: false, checks, release: null };

  add("product", "It names the product and channel its file name says", m.product === product && m.channel === channel && CHANNELS.includes(m.channel) && Object.hasOwn(PRODUCTS, m.product),
    `${m.product} / ${m.channel}`);
  add("version", "The version is three plain numbers", isVersion(m.version), String(m.version));
  add("url", "The installer comes from Hard Keel's own downloads on GitHub, and nowhere else", allowedInstallerUrl(m.url), String(m.url));
  add("size", "The installer's size is stated and sane", Number.isSafeInteger(m.size) && m.size >= 1 && m.size <= MAX_INSTALLER, String(m.size));
  add("sha256", "The installer's SHA-256 is stated", typeof m.sha256 === "string" && /^[0-9a-f]{64}$/.test(m.sha256), String(m.sha256));
  const t = Date.parse(m.released);
  add("released", "The release date is a real date that isn't in the future", typeof m.released === "string" && Number.isFinite(t) && t <= now + CLOCK_SLACK_MS, String(m.released));

  const sig = m.sig && typeof m.sig === "object" ? m.sig : {};
  const key = (keys || []).find((k) => keyIdOf(k) === sig.keyId);
  add("key", "It is signed with one of Hard Keel's release keys", !!key, key ? `key ${sig.keyId}` : `key ${JSON.stringify(sig.keyId)} is not a release key`);
  const msg = signedBytes(m), ed = b64(sig.ed25519), pq = b64(sig.mldsa65);
  let edOk = false, pqOk = false, pqNative = null;
  if (key && ed?.length === 64) {
    try {
      const pub = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: b64(key.ed25519).toString("base64url") }, format: "jwk" });
      edOk = nodeVerify(null, msg, pub, ed) === true;
    } catch { edOk = false; }
  }
  add("ed25519", "The Ed25519 signature matches the signed fields", edOk, ed ? `${ed.length} bytes` : "missing");
  if (key && pq) {
    try { pqOk = pqVerifyNoble(pq, msg, b64(key.mldsa65)) === true; } catch { pqOk = false; }
    pqNative = pqVerifyNative(pq, msg, b64(key.mldsa65));
  }
  add("mldsa65", "The ML-DSA-65 signature (post-quantum) matches the signed fields", pqOk, pq ? `${pq.length} bytes` : "missing");
  add("mldsa65-second", "A second, separate ML-DSA-65 library agrees", pqNative === null ? null : pqNative === pqOk,
    pqNative === null ? "skipped: this Node has no ML-DSA of its own" : pqNative === pqOk ? "Node's OpenSSL gives the same answer" : "Node's OpenSSL gives a different answer");

  const ok = checks.every((c) => c.ok !== false);
  const release = {};
  for (const k of FIELDS) release[k] = m[k];
  return { ok, checks, release: ok ? release : null };
}

/** Reads and parses an update file from its fixed address. Returns { text, json }. */
export async function readUpdateFile(url, opts = {}) {
  const r = await fetchHops(url, { ...opts, timeoutMs: 20_000, accept: "application/json, application/octet-stream" });
  const text = await r.text();
  if (text.length > MAX_UPDATE_FILE) throw new Error(`the update file is ${text.length} bytes, past the ${MAX_UPDATE_FILE} an app will read`);
  return { text, json: JSON.parse(text) };
}

/** SHA-256 and size of a file on disk. */
export function hashFile(path) {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256");
    let size = 0;
    createReadStream(path).on("data", (c) => { size += c.length; h.update(c); }).on("error", reject).on("end", () => resolve({ sha256: h.digest("hex"), size }));
  });
}

/**
 * Downloads an installer to path, hashing as it goes. Stops early if it grows past limit bytes.
 * Returns { sha256, size }. Reuses a file already there when it matches expect.
 */
export async function downloadTo(url, path, { limit = MAX_INSTALLER, expect = null, fetchImpl = fetch } = {}) {
  if (expect) {
    try { if (statSync(path).size === expect.size && (await hashFile(path)).sha256 === expect.sha256) return { sha256: expect.sha256, size: expect.size, reused: true }; } catch {}
  }
  mkdirSync(dirname(path), { recursive: true });
  const r = await fetchHops(url, { fetchImpl, timeoutMs: 15 * 60_000, accept: "application/octet-stream" });
  const h = createHash("sha256");
  let size = 0;
  const out = createWriteStream(path);
  // "close", not "finish": on Windows the file isn't free to run until its handle is closed.
  const done = new Promise((resolve, reject) => { out.on("close", resolve); out.on("error", reject); });
  try {
    for await (const chunk of r.body) {
      size += chunk.length;
      if (size > limit) throw new Error(`the download passed ${limit} bytes`);
      h.update(chunk);
      if (!out.write(chunk)) await new Promise((res) => out.once("drain", res));
    }
    out.end();
    await done;
  } catch (e) {
    out.destroy();
    rmSync(path, { force: true });
    throw e;
  }
  return { sha256: h.digest("hex"), size };
}

/**
 * The version Windows shows for a program (ProductVersion in its version resource), read straight from
 * the file's bytes so it works on any machine. Returns "1.16.0.0"-style text, or null when not found.
 */
export function productVersionIn(buf) {
  const mark = Buffer.from("ProductVersion\0", "utf16le");
  let at = buf.indexOf(mark);
  if (at < 0) return null;
  at += mark.length;
  // The value follows after padding to a four-byte boundary: skip empty UTF-16 units.
  let guard = 0;
  while (at + 1 < buf.length && buf.readUInt16LE(at) === 0 && guard++ < 4) at += 2;
  let end = at;
  while (end + 1 < buf.length && buf.readUInt16LE(end) !== 0 && end - at < 128) end += 2;
  const text = buf.toString("utf16le", at, end);
  return /^\d+(\.\d+){1,3}/.test(text) ? text : null;
}

/** Does Windows' version text ("1.16.0" or "1.16.0.0") mean this version? */
export const sameVersion = (windowsText, version) => typeof windowsText === "string" && (windowsText === version || windowsText.startsWith(`${version}.`));
