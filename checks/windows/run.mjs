// SPDX-License-Identifier: PolyForm-Shield-1.0.0
// Copyright 2026 Hard Keel (https://hardkeel.com)
// The Windows run for one app, on a clean Windows machine with administrator rights. It tests the
// installer people download, not a build made for testing:
//
//   Part 1, a fresh install.   Silent install for the whole computer, the program and its entry in
//     Installed apps, shortcuts, the system update task and who may change it, one run of that task,
//     the app opened and walked page by page with a picture of each, then a full uninstall and a
//     before-and-after comparison of the whole computer.
//   Part 2, an update.         The previous release is installed, the system update task is started the
//     way Windows starts it, and it has to bring the app to the current version through the signed
//     update file with nobody pressing anything. The updated copy is compared file by file with the
//     fresh install from part 1, opened once, and uninstalled, with the same comparison after.
//
//   node windows/run.mjs --product breakwater|benthic --out <folder> [--candidate <installer address>]
//
// With --candidate, part 1 uses that installer (one not signed into the update file yet) and part 2
// installs it over the current release with the same options the update task uses. The signed-file
// path can't be tried for a version that isn't signed yet; the report says so.
// Writes <out>/<product>.json and pictures under <out>/<product>/. Exit code 1 when a step fails.
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import {
  PRODUCTS, allowedInstallerUrl, checkUpdateFile, compareVersions, downloadTo, hashFile, productVersionIn,
  readUpdateFile, sameVersion, updateFileUrl,
} from "../lib/update-file.mjs";
import { RELEASE_KEYS } from "../lib/release-keys.mjs";
import { listReleases, tagVersion } from "../update-files.mjs";
import { leftovers, treeDiff } from "./leftovers.mjs";
import { taskRightsOk } from "./task-rights.mjs";
import { walk } from "./drive.mjs";
import { TOURS } from "./tours.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
const product = arg("product");
const outDir = resolve(arg("out") || "out");
const candidate = arg("candidate") || "";
if (!Object.hasOwn(PRODUCTS, product || "")) { console.error("Needs --product breakwater or benthic."); process.exit(2); }
if (process.platform !== "win32") { console.error("This run changes the computer it runs on and only works on Windows."); process.exit(2); }
if (candidate && !allowedInstallerUrl(candidate)) { console.error("--candidate has to be a release download in Hard-Keel/downloads."); process.exit(2); }

const NAME = PRODUCTS[product];
const shots = join(outDir, product);
const work = join(os.tmpdir(), `hk-release-check-${product}`);
mkdirSync(shots, { recursive: true });
mkdirSync(work, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SYSTEM_FLAG = "--hk-system-update";

// ---------- the record ----------
const record = { kind: "windows", product, name: NAME, mode: candidate ? "candidate" : "released", started: new Date().toISOString(), machine: {}, versions: {}, steps: [], pages: [], notes: [] };
let part = "";
function step(id, title, ok, note = "") {
  record.steps.push({ part, id, title, ok, note: String(note || "") });
  console.log(`  ${ok === null ? "skip" : ok ? "pass" : "FAIL"}  ${title}${note ? `  [${String(note).slice(0, 400)}]` : ""}`);
  return ok;
}
const save = () => { record.finished = new Date().toISOString(); record.ok = record.steps.every((s) => s.ok !== false); writeFileSync(join(outDir, `${product}.json`), JSON.stringify(record, null, 2)); };

// ---------- small Windows helpers ----------
function run(cmd, args, { timeout = 120_000 } = {}) {
  return new Promise((done) => {
    execFile(cmd, args, { windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => done({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, out: String(stdout || ""), err: String(stderr || "") }));
  });
}
/**
 * Runs a program and waits for it, like double-clicking and waiting. Resolves with its exit code.
 * A file that has only just been downloaded can still be held for a moment by Windows' virus scan,
 * so a "busy" answer is tried again for up to a minute before it counts.
 */
async function runWait(exe, args, { timeout = 10 * 60_000 } = {}) {
  for (let tries = 0; ; tries++) {
    const code = await new Promise((done) => {
      let finished = false, c;
      const end = (v) => { if (!finished) { finished = true; clearTimeout(t); done(v); } };
      const t = setTimeout(() => { try { c?.kill(); } catch {} end(-999); }, timeout);
      try { c = spawn(exe, args, { stdio: "ignore", windowsHide: true }); } catch (e) { end(e?.code === "EBUSY" || e?.code === "EPERM" || e?.code === "EACCES" ? "busy" : -998); return; }
      c.on("error", (e) => end(e?.code === "EBUSY" ? "busy" : -998));
      c.on("exit", (n) => end(n ?? -997));
    });
    if (code !== "busy") return code;
    if (tries >= 20) return -996;
    await sleep(3_000);
  }
}
const PS = "pwsh.exe";
/** Runs a PowerShell script, passed encoded so no quoting can change it on the way. */
async function ps(script, { timeout = 120_000 } = {}) {
  const quiet = `$ProgressPreference = 'SilentlyContinue'\n${script}`;
  return run(PS, ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(quiet, "utf16le").toString("base64")], { timeout });
}
async function probe(mode) {
  const out = join(work, `probe-${mode}-${Date.now()}.json`);
  const r = await run(PS, ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(HERE, "probe.ps1"), "-Mode", mode, "-Name", NAME, "-Out", out], { timeout: 5 * 60_000 });
  if (!existsSync(out)) throw new Error(`the ${mode} read didn't finish: ${r.err.slice(0, 400) || r.out.slice(0, 400)}`);
  const json = JSON.parse(readFileSync(out, "utf8").replace(/^\uFEFF/, ""));
  rmSync(out, { force: true });
  return json;
}
const arr = (x) => (Array.isArray(x) ? x : x == null ? [] : [x]);
const exePath = () => join(process.env.ProgramFiles, "Hard Keel", NAME, `${NAME}.exe`);
async function closeApp() {
  // Called only while the update task isn't running, so this closes just the copy the walk opened.
  await run("taskkill.exe", ["/F", "/T", "/IM", `${NAME}.exe`]);
  await sleep(2_000);
}
async function desktopPicture(name) {
  // The whole screen, for anything a page picture can't show. Best effort.
  const file = join(shots, `${name}.png`);
  const r = await ps(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.SystemInformation]::VirtualScreen; $bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Left,$b.Top,0,0,$bmp.Size); $bmp.Save('${file.replace(/'/g, "''")}'); $g.Dispose(); $bmp.Dispose()`, { timeout: 30_000 });
  return r.code === 0 && existsSync(file) ? `${name}.png` : null;
}

// ---------- the checks ----------
async function installSilently(file, label, extra = []) {
  const t0 = Date.now();
  const code = await runWait(file, ["/S", ...extra]);
  step(`${label}-exit`, `The ${label} installs silently, with no window to answer`, code === 0, `exit ${code} after ${Math.round((Date.now() - t0) / 1000)}s`);
  await sleep(3_000);
  return code === 0;
}

async function checkInstalled(version, label) {
  const s = await probe("state");
  step(`${label}-program`, `${NAME}.exe is in C:\\Program Files\\Hard Keel\\${NAME}, at version ${version}`, s.exeExists && sameVersion(s.productVersion, version), s.exeExists ? `Windows shows ${s.productVersion}` : `nothing at ${s.exe}`);
  step(`${label}-one-program`, "It installs one program, named for the app", arr(s.programs).filter((p) => !/^Uninstall /i.test(p)).join(",") === `${NAME}.exe`, arr(s.programs).join(", "));
  const entries = arr(s.uninstall);
  const all = entries.filter((e) => e.hive === "HKLM" || e.hive === "HKLM32");
  step(`${label}-entry`, `Installed apps lists it once, as "Hard Keel | ${NAME}", for the whole computer`, all.length === 1 && entries.length === 1 && all[0].name.startsWith(`Hard Keel | ${NAME}`) && all[0].version === version && /hard keel/i.test(all[0].publisher),
    entries.map((e) => `${e.hive}: ${e.name} ${e.version} by ${e.publisher || "nobody"}`).join("; ") || "no entry");
  const links = arr(s.shortcuts);
  const menu = links.find((l) => /Start Menu\\Programs\\Hard Keel\\/i.test(l.path) && l.path.endsWith(`\\${NAME}.lnk`));
  step(`${label}-shortcut`, `The Start menu has ${NAME} in a Hard Keel folder, pointing at the installed program`, !!menu && menu.target.toLowerCase() === s.exe.toLowerCase(), links.map((l) => l.path.split("\\").slice(-2).join("\\")).join(", ") || "no shortcuts");
  const t = s.task || {};
  step(`${label}-task`, `The update task "\\Hard Keel\\${NAME} update" is there and turned on`, t.exists === true && t.state !== "Disabled", t.exists ? `state ${t.state}` : "no task");
  if (t.exists) {
    step(`${label}-task-system`, "The task runs as the system account", /S-1-5-18|SYSTEM/i.test(t.userId || ""), t.userId);
    step(`${label}-task-action`, "The task runs the installed program with the update option, and nothing else", t.actions === 1 && (t.execute || "").toLowerCase() === s.exe.toLowerCase() && t.arguments === SYSTEM_FLAG, `${t.execute} ${t.arguments}`);
    step(`${label}-task-rights`, "Only the system and administrators may change the task; signed-in people may start it and no more", taskRightsOk(t.sddl), t.sddl || "unread");
    step(`${label}-task-when`, "The task runs after start-up and through the day", arr(t.triggers).some((x) => /Boot/i.test(x)) && arr(t.triggers).length >= 2, arr(t.triggers).join(", "));
  }
  const loose = arr(s.folderRights).filter((l) => /(BUILTIN\\Users|Authenticated Users|Everyone|INTERACTIVE)\s*:.*\((F|M|W|WD|AD)\)/i.test(l) || /(BUILTIN\\Users|Authenticated Users|Everyone)\s*:.*\(.*[,(](F|M|W)\)/i.test(l));
  step(`${label}-folder-rights`, "People without administrator rights can't change the installed files", arr(s.folderRights).length > 0 && loose.length === 0, loose.join(" | ") || `${arr(s.folderRights).length} lines of rights read`);
  record.notes.push(`${label}: the program's own signature reads "${s.signature}"`);
  return s;
}

/** Starts the update task the way Windows does and waits for it to finish one run. */
async function startTask() {
  const r = await ps(`Start-ScheduledTask -TaskPath '\\Hard Keel\\' -TaskName '${NAME} update' -ErrorAction Stop`);
  return r.code === 0 ? "" : (r.err || r.out).trim().slice(0, 300);
}
async function taskStatus() {
  try { const s = await probe("state"); return { state: s, status: s.updates?.status ? JSON.parse(String(s.updates.status).replace(/^\uFEFF/, "")) : null }; } catch { return { state: null, status: null }; }
}

async function uninstall(label) {
  await closeApp();
  // The quiet uninstall command exactly as Installed apps holds it, run the way Windows runs it.
  const r = await ps([
    "$u = Get-ChildItem 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' -ErrorAction SilentlyContinue | Get-ItemProperty | Where-Object { $_.DisplayName -like 'Hard Keel | " + NAME + "*' } | Select-Object -First 1",
    "if (-not $u -or -not $u.QuietUninstallString) { 'no uninstall command in Installed apps'; exit 3 }",
    "$u.QuietUninstallString",
    "$p = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', $u.QuietUninstallString -Wait -PassThru",
    "exit $p.ExitCode",
  ].join("\n"), { timeout: 5 * 60_000 });
  // The uninstaller copies itself to a temporary folder and carries on from there: wait for the program to go.
  for (let i = 0; i < 60 && existsSync(exePath()); i++) await sleep(2_000);
  await sleep(8_000);
  step(`${label}-uninstall`, "It uninstalls silently, from the command Installed apps holds", r.code === 0 && !existsSync(exePath()), `exit ${r.code}: ${r.out.trim().split(/\r?\n/)[0] || ""}`);
  return !existsSync(exePath());
}

async function compareWithBefore(before, label) {
  const after = await probe("snapshot");
  const d = leftovers(before, after);
  step(`${label}-nothing-left`, "After the uninstall, none of its programs, tasks, shortcuts or registry entries remain", d.left.length === 0,
    d.left.length ? d.left.map((e) => `${e.place}: ${e.item}`).join(" | ").slice(0, 1500) : "nothing of Hard Keel's is left");
  step(`${label}-settings-kept`, "The person's own settings stay behind, by design, and nothing else of theirs is touched", null,
    d.kept.length ? `kept: ${d.kept.map((e) => `${e.place}\\${e.item} (${e.why})`).join("; ")}` : "nothing was kept");
  record.leftovers = record.leftovers || {};
  record.leftovers[label] = { left: d.left, kept: d.kept, other: d.other.slice(0, 60), otherCount: d.other.length };
  return d;
}

async function main() {
  // ---------- what's out, and what we're testing ----------
  part = "Before anything is installed";
  console.log(`\n${NAME}: ${part}`);
  const ver = await ps("[System.Environment]::OSVersion.Version.ToString(); (Get-CimInstance Win32_OperatingSystem).Caption; ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)");
  const [winVer, winName, isAdmin] = ver.out.trim().split(/\r?\n/).map((x) => x.trim());
  record.machine = { windows: `${winName || ""} ${winVer || ""}`.trim(), node: process.version, runner: process.env.RUNNER_NAME || os.hostname() };
  step("admin", "The run has administrator rights, as the installer needs", isAdmin === "True", record.machine.windows);

  const got = await readUpdateFile(updateFileUrl(product, "windows-machine"));
  const checked = checkUpdateFile(got.json, { product, channel: "windows-machine", keys: RELEASE_KEYS });
  step("update-file", "The signed update file for the whole-computer copy passes every rule", checked.ok, checked.ok ? `version ${got.json.version}, key ${got.json.sig?.keyId}` : checked.checks.filter((c) => c.ok === false).map((c) => c.id).join(", "));
  if (!checked.release) throw new Error("the signed update file didn't check out, so there is nothing safe to install");
  const signed = checked.release;
  record.versions.signed = signed.version;

  const signedExe = join(work, `${NAME}-${signed.version}-signed.exe`);
  const dl = await downloadTo(signed.url, signedExe, { limit: signed.size + 1, expect: signed });
  step("installer-matches", "The installer on the downloads page is, byte for byte, the one the update file names", dl.size === signed.size && dl.sha256 === signed.sha256, `${dl.size} bytes, SHA-256 ${dl.sha256}`);
  if (dl.sha256 !== signed.sha256) throw new Error("the installer doesn't match its signed hash; not running it");

  let testExe = signedExe, testVersion = signed.version;
  if (candidate) {
    testExe = join(work, `${NAME}-candidate.exe`);
    const c = await downloadTo(candidate, testExe);
    const shown = productVersionIn(readFileSync(testExe));
    testVersion = (shown || "").split(".").slice(0, 3).join(".");
    record.versions.candidate = testVersion;
    record.candidate = { url: candidate, size: c.size, sha256: c.sha256 };
    step("candidate", "The candidate installer downloads and says which version it is", !!shown && compareVersions(testVersion, signed.version) !== null, `version ${shown}, ${c.size} bytes, SHA-256 ${c.sha256}`);
    record.notes.push(`Candidate ${testVersion} isn't signed into the update file yet, so the update in part 2 runs the installer directly with the options the update task uses. Run this check again after signing for the full path.`);
  }
  record.versions.tested = testVersion;

  // The release before the one under test, for the update in part 2.
  const releases = await listReleases();
  const olderThan = candidate ? null : testVersion;
  const prev = releases
    .map((r) => ({ r, v: tagVersion(product, r.tag) }))
    .filter((x) => x.v && !x.r.draft && (olderThan ? compareVersions(x.v, olderThan) === -1 : compareVersions(x.v, signed.version) <= 0))
    .map((x) => ({ ...x, asset: x.r.assets.find((a) => /-win\.exe$/.test(a.name) && !/one-person/.test(a.name)) }))
    .filter((x) => x.asset)
    .sort((a, b) => compareVersions(b.v, a.v))[0];
  record.versions.previous = prev?.v || null;
  step("previous", "There is an earlier release to update from", !!prev, prev ? `${prev.v} (${prev.asset.name})` : "none found on the downloads page");

  const before = await probe("snapshot");
  const mine = Object.entries(before.places).flatMap(([place, list]) => arr(list).filter((i) => /hard keel|breakwater|benthic/i.test(i)).map((i) => `${place}: ${i}`));
  step("clean-start", "The test machine starts with nothing of Hard Keel's on it", mine.length === 0, mine.slice(0, 6).join(" | ") || "clean");

  // ---------- part 1: fresh install ----------
  part = `Part 1: a fresh install of ${testVersion}`;
  console.log(`\n${NAME}: ${part}`);
  let freshTree = null;
  if (await installSilently(testExe, "installer")) {
    await checkInstalled(testVersion, "fresh");
    // One run of the update task on a copy that is already current: it should say so and change nothing.
    const err = await startTask();
    let st = null;
    for (let i = 0; i < 90; i++) { await sleep(2_000); st = await taskStatus(); if (st.status && st.state?.task?.state !== "Running") break; }
    step("fresh-task-run", "Started by hand, the update task runs as the system account and reports that this copy is current", !err && st?.status?.state === "current" && sameVersion(st.state?.productVersion, testVersion),
      err || `note says ${JSON.stringify(st?.status)}; last result ${st?.state?.task?.lastResult}`);
    const up = st?.state?.updates || {};
    const looseUp = arr(up.rights).filter((l) => /(BUILTIN\\Users|Authenticated Users|Everyone|INTERACTIVE)\s*:.*\((F|M|W|WD|AD)\)/i.test(l));
    step("fresh-update-folder", "The folder updates are downloaded into can't be written by people without administrator rights", up.exists === true && looseUp.length === 0, looseUp.join(" | ") || arr(up.files).join(", "));

    // Open it and walk every page.
    await closeApp();
    const w = await walk(TOURS[product](exePath()), shots, { log: (l) => console.log(l) });
    record.pages = w.pages.map((p) => ({ ...p, file: `${product}/${p.file}` }));
    record.walk = { problems: w.problems, errors: w.errors, console: w.console };
    step("fresh-opens", "The app opens by script on a machine that has never run it", w.opened, w.opened ? `${w.pages.length} pages pictured` : w.problems[0]);
    step("fresh-pages", "Every page in the walk comes up, with a picture of each", w.ok, w.problems.filter((p) => !p.startsWith("(optional)")).join(" | ") || `${w.pages.length} pictures`);
    step("fresh-no-errors", "No page throws an error while it is walked", w.opened ? w.errors.length === 0 : null, w.errors.join(" | ") || (w.opened ? "none" : "skipped: the app didn't open"));
    if (w.problems.some((p) => p.startsWith("(optional)"))) record.notes.push(`Optional stops that didn't come up: ${w.problems.filter((p) => p.startsWith("(optional)")).join("; ")}`);
    const full = await desktopPicture("desktop-with-app-open");
    if (full) record.pages.push({ name: "desktop-with-app-open", file: `${product}/${full}`, note: "The whole screen with the app open", heading: "", text: "" });
    await closeApp();
    freshTree = await probe("tree");
    step("fresh-files", "The installed files can be listed and hashed", arr(freshTree.files).length > 20, `${arr(freshTree.files).length} files`);
    if (await uninstall("fresh")) await compareWithBefore(before, "fresh");
  }
  save();

  // ---------- part 2: update from the previous release ----------
  part = candidate ? `Part 2: ${testVersion} installed over ${signed.version}, as the update task would` : `Part 2: an update from ${prev?.v || "the previous release"} to ${signed.version} through the signed update file`;
  console.log(`\n${NAME}: ${part}`);
  const fromExe = candidate ? signedExe : prev ? join(work, `${NAME}-${prev.v}-previous.exe`) : null;
  const fromVersion = candidate ? signed.version : prev?.v;
  if (!fromExe) { step("update", "An update from the previous release", null, "skipped: no earlier release to start from"); save(); return; }
  if (!candidate) {
    const d = await downloadTo(prev.asset.url, fromExe);
    const want = prev.asset.digest ? prev.asset.digest === `sha256:${d.sha256}` : d.size === prev.asset.size;
    step("previous-download", `The previous installer (${prev.v}) downloads as GitHub lists it`, want, `${d.size} bytes, SHA-256 ${d.sha256}`);
  }
  if (await installSilently(fromExe, "previous release")) {
    const s0 = await probe("state");
    step("previous-installed", `The previous release is in place at ${fromVersion}, with its update task`, sameVersion(s0.productVersion, fromVersion) && s0.task?.exists === true, `Windows shows ${s0.productVersion}; task ${s0.task?.exists ? s0.task.state : "missing"}`);
    const t0 = Date.now();
    let after = null;
    if (candidate) {
      const code = await runWait(testExe, ["/S", "--updated"]);
      await sleep(5_000);
      after = await probe("state");
      step("update-installs", `The candidate installs over ${fromVersion} silently, with the update task's own options`, code === 0 && sameVersion(after.productVersion, testVersion), `exit ${code}; Windows shows ${after.productVersion}`);
    } else {
      const err = await startTask();
      step("update-task-starts", "The update task starts", !err, err || "started");
      // The task downloads the installer (about 95 MB), checks it and installs it. Wait for the new version to be in Installed apps.
      let seen = [];
      for (let i = 0; i < 300; i++) {
        await sleep(3_000);
        const st = await taskStatus();
        after = st.state;
        const tag = st.status ? `${st.status.state}${st.status.version ? ` ${st.status.version}` : ""}` : "";
        if (tag && seen[seen.length - 1] !== tag) seen.push(tag);
        const entry = arr(after?.uninstall).find((e) => e.version === signed.version);
        if (after && sameVersion(after.productVersion, signed.version) && entry && after.task?.state !== "Running") break;
        if (st.status?.state === "error" && after?.task?.state !== "Running" && i > 10) break;
      }
      const secs = Math.round((Date.now() - t0) / 1000);
      step("update-installs", `With nobody pressing anything, the task brings ${fromVersion} to ${signed.version} through the signed update file`, !!after && sameVersion(after.productVersion, signed.version),
        `Windows shows ${after?.productVersion} after ${secs}s; the task's notes went: ${seen.join(" -> ") || "none"}`);
      record.updateLog = arr(after?.updates?.log);
      step("update-log", "The task's own log names the version it downloaded, checked and installed", arr(after?.updates?.log).filter((l) => l.includes(signed.version)).length >= 2, arr(after?.updates?.log).slice(-4).join(" | "));
    }
    const target = candidate ? testVersion : signed.version;
    await sleep(4_000);
    const s1 = await checkInstalled(target, "updated");
    // A second run should now find nothing to do.
    if (!candidate) {
      const err = await startTask();
      let st = null;
      for (let i = 0; i < 60; i++) { await sleep(2_000); st = await taskStatus(); if (st.status?.state === "current" && st.state?.task?.state !== "Running") break; }
      step("update-settles", "Run again, the task finds nothing newer and leaves the app alone", !err && st?.status?.state === "current" && sameVersion(st.state?.productVersion, target), `note says ${JSON.stringify(st?.status)}`);
      const leftExe = arr(st?.state?.updates?.files).filter((f) => /\.(exe|part)\b/i.test(f));
      step("update-tidy", "The downloaded installer is cleared away once it's installed", leftExe.length === 0, leftExe.join(", ") || arr(st?.state?.updates?.files).join(", "));
    }
    const tree = await probe("tree");
    if (freshTree && (candidate || target === record.versions.tested)) {
      const d = treeDiff(freshTree, tree);
      step("update-same-as-fresh", "The updated copy is the same, file for file, as a fresh install", d.same, d.same ? `${d.count} files identical` : `changed: ${d.changed.slice(0, 8).join(", ")}; only in the fresh copy: ${d.onlyA.slice(0, 8).join(", ")}; only in the updated copy: ${d.onlyB.slice(0, 8).join(", ")}`);
    }
    // Opens after the update: first page only.
    await closeApp();
    const tour = TOURS[product](exePath());
    const first = { ...tour, steps: [tour.steps[0], { shot: "after-update-first-page", note: `First page after the update to ${target}` }] };
    const w = await walk(first, shots, { port: 9334, log: (l) => console.log(l) });
    record.pages.push(...w.pages.map((p) => ({ ...p, file: `${product}/${p.file}` })));
    step("update-opens", "The updated app opens", w.ok, w.problems.join(" | ") || "first page pictured");
    await closeApp();
    if (await uninstall("updated")) await compareWithBefore(before, "updated");
    void s1;
  }
  save();
}

try { await main(); } catch (e) {
  step("stopped", "The run finished", false, String(e?.stack || e).slice(0, 600));
}
save();
await closeApp().catch(() => {});
console.log(`\n${NAME}: ${record.ok ? "every step passed" : `${record.steps.filter((s) => s.ok === false).length} step(s) failed`}`);
process.exit(record.ok ? 0 : 1);
