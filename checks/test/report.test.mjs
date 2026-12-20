// SPDX-License-Identifier: PolyForm-Shield-1.0.0
// Copyright 2026 Hard Keel (https://hardkeel.com)
import test from "node:test";
import assert from "node:assert/strict";
import { build, html, markdown } from "../report.mjs";
import { LOOK_EVERY_MS } from "../windows/drive.mjs";
import { TOURS } from "../windows/tours.mjs";

const uf = (ok) => ({ ok, files: [{ file: "benthic-windows-machine.json", version: "1.16.0", checks: [{ id: "ed25519", title: "The Ed25519 signature matches", ok, note: "64 bytes" }] }], across: [] });
const app = (product, ok) => ({ kind: "windows", product, name: product === "benthic" ? "Benthic" : "Breakwater", mode: "released", ok, versions: { tested: "1.16.0", previous: "1.15.0", signed: "1.16.0" },
  machine: { windows: "Windows Server 2025" }, notes: [], pages: [{ name: "01-welcome", file: `${product}/01-welcome.png`, heading: "Welcome <b>", overflow: 0 }],
  steps: [{ part: "Part 1", id: "x", title: "It installs", ok: true, note: "exit 0" }, { part: "Part 2", id: "y", title: "It updates", ok, note: "Windows shows 1.15.0" }, { part: "Part 2", id: "z", title: "Settings stay", ok: null, note: "kept" }] });

test("everything passing gives one pass, with a line per app", () => {
  const r = build({ updateFiles: uf(true), apps: [app("benthic", true), app("breakwater", true)], expect: ["benthic", "breakwater"] });
  assert.equal(r.ok, true);
  assert.equal(r.sections.length, 3);
  assert.match(markdown(r), /release check: PASS/);
  assert.match(markdown(r), /Benthic on Windows \| \*\*PASS\*\*/);
});

test("one failed step fails its app and the whole report, and is listed first", () => {
  const r = build({ updateFiles: uf(true), apps: [app("benthic", true), app("breakwater", false)], expect: [] });
  assert.equal(r.ok, false);
  assert.deepEqual(r.failed.map((f) => f.title), ["It updates"]);
  assert.match(markdown(r), /What failed/);
  assert.match(html(r), /class="w fail">FAIL/);
});

test("a run that never wrote a result counts as failed, not as nothing to report", () => {
  const r = build({ updateFiles: uf(true), apps: [app("benthic", true)], expect: ["benthic", "breakwater"] });
  assert.equal(r.ok, false);
  assert.equal(r.sections.find((s) => s.id === "breakwater").ok, false);
});

test("a bad update file fails the report even when both apps pass", () => {
  assert.equal(build({ updateFiles: uf(false), apps: [app("benthic", true), app("breakwater", true)], expect: [] }).ok, false);
});

test("words from a page are shown as text, never as markup", () => {
  const out = html(build({ updateFiles: uf(true), apps: [app("benthic", true)], expect: [] }));
  assert.ok(out.includes("Welcome &lt;b&gt;"));
  assert.ok(!out.includes("Welcome <b>"));
});

test("each walk starts by waiting for its first page and ends with pictures", () => {
  for (const make of Object.values(TOURS)) {
    const t = make("C:\\Program Files\\Hard Keel\\App\\App.exe");
    assert.ok(t.steps[0].wait, t.name);
    assert.ok(t.steps.filter((s) => s.shot || s.each).length >= 8, t.name);
    assert.ok(t.window.test("file:///C:/Program%20Files/Hard%20Keel/App/resources/app/ui/index.html"));
    assert.ok(!t.window.test("file:///C:/x/ui/splash.html"));
  }
  assert.equal(LOOK_EVERY_MS, 263);
});
