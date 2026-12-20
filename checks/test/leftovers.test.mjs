// SPDX-License-Identifier: PolyForm-Shield-1.0.0
// Copyright 2026 Hard Keel (https://hardkeel.com)
import test from "node:test";
import assert from "node:assert/strict";
import { classify, isOurs, leftovers, newEntries, treeDiff } from "../windows/leftovers.mjs";

const before = { places: { "Program Files": ["Git", "nodejs"], "Scheduled tasks": ["\\Microsoft\\Windows\\Defrag\\ScheduledDefrag"], "AppData\\Roaming": ["npm"], "Registry: HKLM\\Software": ["Microsoft"] } };

test("a clean uninstall leaves nothing new", () => {
  const r = leftovers(before, structuredClone(before));
  assert.deepEqual(r, { left: [], kept: [], other: [] });
});

test("a program folder, a task, a shortcut or a start-up entry left behind is a failure", () => {
  const after = structuredClone(before);
  after.places["Program Files"].push("Hard Keel");
  after.places["Scheduled tasks"].push("\\Hard Keel\\Breakwater update");
  after.places["Shortcuts to Hard Keel"] = ["C:\\Users\\Public\\Desktop\\Breakwater.lnk -> C:\\Program Files\\Hard Keel\\Breakwater\\Breakwater.exe"];
  after.places["Starts with Windows (this person)"] = ["com.hardkeel.breakwater = \"C:\\Program Files\\Hard Keel\\Breakwater\\Breakwater.exe\" --hidden"];
  after.places["Installed apps"] = ["HKLM: Hard Keel | Benthic 1.16.0 [abc] at C:\\Program Files\\Hard Keel\\Benthic"];
  after.places["Registry keys that point at Hard Keel"] = ["HKEY_LOCAL_MACHINE\\Software\\8a2b : InstallLocation = C:\\Program Files\\Hard Keel\\Benthic"];
  after.places["System account AppData\\Roaming"] = ["Breakwater"];
  const r = leftovers(before, after);
  assert.equal(r.left.length, 7);
  assert.equal(r.kept.length, 0);
});

test("the person's settings are kept on purpose and listed apart", () => {
  const after = structuredClone(before);
  after.places["AppData\\Roaming"].push("Breakwater", "Hard Keel Migration Planner");
  after.places["Documents"] = ["Hard Keel"];
  const r = leftovers(before, after);
  assert.equal(r.left.length, 0);
  assert.deepEqual(r.kept.map((k) => k.item), ["Breakwater", "Hard Keel Migration Planner", "Hard Keel"]);
});

test("the system account's copy of the settings is not the person's, so it counts as left behind", () => {
  const r = classify([{ place: "System account AppData\\Roaming", item: "Hard Keel Migration Planner" }]);
  assert.equal(r.left.length, 1);
});

test("what Windows did meanwhile is listed apart and never fails the run", () => {
  const after = structuredClone(before);
  after.places["Scheduled tasks"].push("\\Microsoft\\Windows\\UpdateOrchestrator\\Reboot");
  after.places["Registry: HKLM\\Software"].push("Contoso");
  const r = leftovers(before, after);
  assert.equal(r.left.length, 0);
  assert.equal(r.other.length, 2);
});

test("names that mark something as Hard Keel's", () => {
  for (const n of ["Hard Keel", "hardkeel-breakwater-updater", "Breakwater.lnk", "Benthic", "com.hardkeel.migrationplanner", "Keelhaven Helper", "Hard Keel Security Risk Scanner"]) assert.equal(isOurs(n), true, n);
  for (const n of ["Microsoft", "keel", "Git", "breakfast"]) assert.equal(isOurs(n), false, n);
});

test("new entries are found per place, and a place that is new counts whole", () => {
  assert.deepEqual(newEntries({ places: { a: ["x"] } }, { places: { a: ["x", "y"], b: ["z"] } }), [{ place: "a", item: "y" }, { place: "b", item: "z" }]);
});

test("two copies of the app are compared file by file", () => {
  const a = { files: [{ path: "Breakwater.exe", size: 5, sha256: "aa" }, { path: "resources\\app\\main.js", size: 9, sha256: "bb" }] };
  assert.equal(treeDiff(a, structuredClone(a)).same, true);
  const b = structuredClone(a);
  b.files[1].sha256 = "cc";
  b.files.push({ path: "extra.dll", size: 1, sha256: "dd" });
  const d = treeDiff(a, b);
  assert.equal(d.same, false);
  assert.deepEqual(d.changed, ["resources\\app\\main.js"]);
  assert.deepEqual(d.onlyB, ["extra.dll"]);
});

test("who may change the update task is read from its security text", async () => {
  const { taskRightsOk } = await import("../windows/task-rights.mjs");
  // As the installer writes it, and as Windows hands it back.
  assert.equal(taskRightsOk("D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;AU)"), true);
  assert.equal(taskRightsOk("D:(A;;FA;;;SY)(A;;FA;;;BA)(A;;0x1200a9;;;AU)(A;;FR;;;SY)"), true);
  // Signed-in people able to change it, anyone else on the list, or administrators missing: all failures.
  assert.equal(taskRightsOk("D:(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;AU)"), false);
  assert.equal(taskRightsOk("D:(A;;FA;;;SY)(A;;FA;;;BA)(A;;0x1201bf;;;AU)"), false);
  assert.equal(taskRightsOk("D:(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;AU)(A;;FA;;;WD)"), false);
  assert.equal(taskRightsOk("D:(A;;FA;;;SY)(A;;FRFX;;;AU)"), false);
  assert.equal(taskRightsOk(""), false);
});
