// SPDX-License-Identifier: PolyForm-Shield-1.0.0
// Copyright 2026 Hard Keel (https://hardkeel.com)
// The update-file rules, tested against a throwaway key made here, never a real one. Each test plants
// one fault a real attack or a real slip would cause and expects the matching rule to fail.
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, sign as edSign } from "node:crypto";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import {
  FIELDS, FORMAT, MAX_UPDATE_FILE, allowedHop, allowedInstallerUrl, checkUpdateFile, compareVersions, keyIdOf,
  productVersionIn, sameVersion, signedBytes, updateFileUrl,
} from "../lib/update-file.mjs";
import { RELEASE_KEYS } from "../lib/release-keys.mjs";
import { tagVersion } from "../update-files.mjs";

function makeKey() {
  const ed = generateKeyPairSync("ed25519");
  const pq = ml_dsa65.keygen(new Uint8Array(randomBytes(32)));
  const pub = { ed25519: Buffer.from(ed.publicKey.export({ format: "jwk" }).x, "base64url").toString("base64"), mldsa65: Buffer.from(pq.publicKey).toString("base64") };
  return { pub, sign(m) {
    const msg = signedBytes(m);
    return { keyId: keyIdOf(pub), ed25519: edSign(null, msg, ed.privateKey).toString("base64"), mldsa65: Buffer.from(ml_dsa65.sign(msg, pq.secretKey)).toString("base64") };
  } };
}
const KEY = makeKey();
const base = () => ({ format: FORMAT, product: "breakwater", channel: "windows-machine", version: "0.3.2",
  url: "https://github.com/Hard-Keel/downloads/releases/download/breakwater-v0.3.2/Breakwater-0.3.2-win.exe",
  size: 95644816, sha256: "5d".repeat(32), released: "2026-12-19T23:40:19.109Z" });
const signed = (change = {}) => { const m = { ...base(), ...change }; return { ...m, sig: KEY.sign(m) }; };
const run = (m, over = {}) => checkUpdateFile(m, { product: "breakwater", channel: "windows-machine", keys: [KEY.pub], now: Date.parse("2026-12-20T00:00:00Z"), ...over });
const failed = (r) => r.checks.filter((c) => c.ok === false).map((c) => c.id);

test("a properly signed update file passes every rule", () => {
  const r = run(signed());
  assert.deepEqual(failed(r), []);
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.release), [...FIELDS]);
});

test("the real release key has the id the apps print", () => {
  assert.equal(keyIdOf(RELEASE_KEYS[0]), RELEASE_KEYS[0].id);
});

test("changing any signed field after signing breaks both signatures", () => {
  const changes = { version: "0.3.3", size: 95644817, sha256: "5e".repeat(32), released: "2026-12-19T23:40:20.000Z",
    url: "https://github.com/Hard-Keel/downloads/releases/download/breakwater-v0.3.2/Other.exe" };
  for (const [k, v] of Object.entries(changes)) {
    const m = signed();
    m[k] = v;
    const f = failed(run(m));
    assert.ok(f.includes("ed25519") && f.includes("mldsa65"), `${k}: ${f}`);
  }
});

test("a file signed for one product or channel is refused for another", () => {
  assert.ok(failed(run(signed(), { product: "benthic" })).includes("product"));
  assert.ok(failed(run(signed(), { channel: "windows" })).includes("product"));
  assert.ok(failed(run(signed({ channel: "linux" }), { channel: "linux" })).includes("product"));
});

test("a file signed by a key that isn't a release key is refused", () => {
  const other = makeKey();
  const m = base();
  const r = run({ ...m, sig: other.sign(m) });
  assert.deepEqual(failed(r), ["key", "ed25519", "mldsa65"]);
  assert.equal(r.release, null);
});

test("one good signature is not enough: each half is checked by itself", () => {
  const m = signed();
  const other = makeKey().sign(base());
  assert.deepEqual(failed(run({ ...m, sig: { ...m.sig, mldsa65: other.mldsa65 } })), ["mldsa65"]);
  assert.deepEqual(failed(run({ ...m, sig: { ...m.sig, ed25519: other.ed25519 } })), ["ed25519"]);
  assert.ok(failed(run({ ...m, sig: { keyId: m.sig.keyId } })).includes("mldsa65"));
  const { sig, ...bare } = m;
  assert.ok(failed(run(bare)).includes("key"));
});

test("an installer may only come from Hard Keel's downloads on GitHub", () => {
  const bad = [
    "http://github.com/Hard-Keel/downloads/releases/download/v1/a.exe",
    "https://github.com.evil.example/Hard-Keel/downloads/releases/download/v1/a.exe",
    "https://github.com/Hard-Keel/other/releases/download/v1/a.exe",
    "https://github.com/Hard-Keel/downloads/releases/download/v1/../../../x/a.exe",
    "https://github.com/Hard-Keel/downloads/releases/download/v1/a.exe?x=1",
    "https://github.com/Hard-Keel/downloads/releases/download/v1/a.msi",
    "https://user@github.com/Hard-Keel/downloads/releases/download/v1/a.exe",
    "https://github.com:8443/Hard-Keel/downloads/releases/download/v1/a.exe",
    "https://github.com/Hard-Keel/downloads/releases/download/v1/sub/a.exe",
  ];
  for (const url of bad) {
    assert.equal(allowedInstallerUrl(url), false, url);
    assert.ok(failed(run(signed({ url }))).includes("url"), url);
  }
  assert.equal(allowedInstallerUrl(base().url), true);
  assert.equal(allowedHop("https://release-assets.githubusercontent.com/x"), true);
  assert.equal(allowedHop("https://githubusercontent.com.evil.example/x"), false);
  assert.equal(allowedHop("http://github.com/x"), false);
});

test("odd versions, sizes, hashes and dates are refused even when signed", () => {
  assert.ok(failed(run(signed({ version: "1.2" }))).includes("version"));
  assert.ok(failed(run(signed({ version: "1.2.3-beta" }))).includes("version"));
  assert.ok(failed(run(signed({ size: 0 }))).includes("size"));
  assert.ok(failed(run(signed({ size: 500 * 1024 * 1024 }))).includes("size"));
  assert.ok(failed(run(signed({ sha256: "5D".repeat(32) }))).includes("sha256"));
  assert.ok(failed(run(signed({ released: "2026-12-22T00:00:00Z" }))).includes("released"));
  assert.ok(failed(run(signed({ released: "soon" }))).includes("released"));
  assert.ok(failed(run(signed({ format: "hk-release-2" }))).includes("shape"));
  assert.equal(run(null).ok, false);
  assert.equal(run([]).ok, false);
});

test("versions compare by number, not by text", () => {
  assert.equal(compareVersions("1.10.0", "1.9.9"), 1);
  assert.equal(compareVersions("0.3.2", "0.3.2"), 0);
  assert.equal(compareVersions("0.3.1", "0.3.2"), -1);
  assert.equal(compareVersions("1.2", "1.2.0"), null);
  assert.equal(sameVersion("1.16.0.0", "1.16.0"), true);
  assert.equal(sameVersion("1.16.01", "1.16.0"), false);
  assert.equal(sameVersion(null, "1.16.0"), false);
});

test("the version Windows shows is read from a program's bytes", () => {
  const pad = Buffer.alloc(64, 0x41);
  const res = Buffer.concat([Buffer.from("ProductVersion\0", "utf16le"), Buffer.alloc(2), Buffer.from("1.16.0.0\0", "utf16le")]);
  assert.equal(productVersionIn(Buffer.concat([pad, res, pad])), "1.16.0.0");
  assert.equal(productVersionIn(pad), null);
});

test("update files live at one fixed address each, and tags map to versions", () => {
  assert.equal(updateFileUrl("benthic", "windows-machine"), "https://github.com/Hard-Keel/downloads/releases/download/updates/benthic-windows-machine.json");
  assert.equal(tagVersion("benthic", "v1.16.0"), "1.16.0");
  assert.equal(tagVersion("breakwater", "breakwater-v0.3.2"), "0.3.2");
  assert.equal(tagVersion("benthic", "breakwater-v0.3.2"), null);
  assert.equal(tagVersion("breakwater", "updates"), null);
  assert.equal(MAX_UPDATE_FILE, 65_291);
});
