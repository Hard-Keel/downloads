// SPDX-License-Identifier: PolyForm-Shield-1.0.0
// Copyright 2026 Hard Keel (https://hardkeel.com)
// Turns the results of one run into one report: pass or fail per app, every step with what was seen,
// and a sheet of every page picture. Writes report.html (open it from the folder, pictures beside it),
// summary.md (shown on the run's page on GitHub) and report.json (for a program to read).
//
//   node report.mjs --in <folder with update-files.json, benthic.json, breakwater.json> [--expect benthic,breakwater]
// Exit code 1 when anything failed or an expected result is missing.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const read = (dir, name) => { try { return JSON.parse(readFileSync(join(dir, name), "utf8")); } catch { return null; } };
const word = (ok) => (ok === null ? "note" : ok ? "pass" : "FAIL");

/** One verdict per section: { title, ok, lines, counts }. Pure, so it can be tested anywhere. */
export function build({ updateFiles, apps, expect = [] }) {
  const sections = [];
  if (updateFiles) {
    const rows = [];
    for (const f of updateFiles.files) for (const c of f.checks) rows.push({ group: `${f.file}${f.version ? ` (version ${f.version})` : ""}`, ...c });
    for (const c of updateFiles.across) rows.push({ group: "Across the files", ...c });
    sections.push({ id: "update-files", title: "Signed update files", ok: updateFiles.ok === true, rows,
      line: updateFiles.files.map((f) => `${f.file} ${f.version || "unread"}`).join(", ") });
  }
  for (const a of apps) {
    const rows = a.steps.map((s) => ({ group: s.part, id: s.id, title: s.title, ok: s.ok, note: s.note }));
    const v = a.versions || {};
    sections.push({ id: a.product, title: `${a.name} on Windows`, ok: a.ok === true, rows, pages: a.pages || [], notes: a.notes || [], leftovers: a.leftovers || {}, machine: a.machine, mode: a.mode,
      line: a.mode === "candidate" ? `candidate ${v.candidate} over ${v.signed}` : `${v.tested || "?"}, and an update from ${v.previous || "?"}` });
  }
  for (const p of expect) if (!apps.some((a) => a.product === p)) sections.push({ id: p, title: `${p[0].toUpperCase()}${p.slice(1)} on Windows`, ok: false, rows: [{ group: "", id: "missing", title: "The Windows run produced a result", ok: false, note: "no result file: the run stopped before it could write one" }], line: "no result" });
  const failed = sections.flatMap((s) => s.rows.filter((r) => r.ok === false).map((r) => ({ section: s.title, ...r })));
  return { ok: sections.length > 0 && sections.every((s) => s.ok), sections, failed };
}

export function markdown(r, { when = new Date().toISOString(), run = "" } = {}) {
  const out = [`## Hard Keel release check: ${r.ok ? "PASS" : "FAIL"}`, "", `${when.replace("T", " ").slice(0, 16)} UTC${run ? ` · ${run}` : ""}`, "", "| | Result | What was tested |", "| --- | --- | --- |"];
  for (const s of r.sections) out.push(`| ${s.title} | **${s.ok ? "PASS" : "FAIL"}** | ${s.line} · ${s.rows.filter((x) => x.ok === true).length} passed, ${s.rows.filter((x) => x.ok === false).length} failed |`);
  if (r.failed.length) {
    out.push("", "### What failed", "");
    for (const f of r.failed) out.push(`- **${f.section}${f.group ? `, ${String(f.group).split(":")[0].toLowerCase()}` : ""}:** ${f.title}${f.note ? `: \`${String(f.note).slice(0, 500).replace(/`/g, "'")}\`` : ""}`);
  }
  for (const s of r.sections) {
    out.push("", `<details><summary>${s.title}: every step</summary>`, "");
    let group = null;
    for (const row of s.rows) {
      if (row.group !== group) { group = row.group; out.push("", `**${group}**`, ""); }
      out.push(`- ${word(row.ok)}: ${row.title}${row.note ? `: \`${String(row.note).slice(0, 300).replace(/`/g, "'")}\`` : ""}`);
    }
    if (s.notes?.length) { out.push("", "**Notes**", ""); for (const n of s.notes) out.push(`- ${n}`); }
    if (s.pages?.length) out.push("", `${s.pages.length} page pictures are in the report file (download "release-report" below).`);
    out.push("", "</details>");
  }
  return out.join("\n");
}

export function html(r, { when = new Date().toISOString(), run = "" } = {}) {
  const css = `:root{--bg:#0a0e12;--panel:#10161d;--line:#1d2731;--ink:#e8e6e4;--muted:#93a0ab;--teal:#5aa99d;--red:#e0685c;--amber:#d9a441}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 Inter,"Segoe UI",system-ui,sans-serif}
main{max-width:1080px;margin:0 auto;padding:48px 28px 80px}h1{font-size:28px;font-weight:600;margin:0 0 4px;letter-spacing:.01em}
.brand{font:600 12px/1 "IBM Plex Mono",ui-monospace,monospace;letter-spacing:.28em;color:var(--teal);margin-bottom:22px}
.when{color:var(--muted);margin-bottom:34px}.verdict{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px;margin-bottom:40px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:18px 20px}.card b{display:block;font-size:22px;margin:6px 0 4px}
.card span{color:var(--muted);font-size:13.5px}.pass{color:var(--teal)}.fail{color:var(--red)}.note{color:var(--amber)}
h2{font-size:20px;font-weight:600;margin:46px 0 6px;padding-top:26px;border-top:1px solid var(--line)}h3{font-size:13px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin:26px 0 8px}
table{width:100%;border-collapse:collapse}td{padding:7px 10px 7px 0;border-bottom:1px solid var(--line);vertical-align:top}td.w{width:52px;font:600 12px/1.9 "IBM Plex Mono",ui-monospace,monospace}
td small{display:block;color:var(--muted);font:12px/1.45 "IBM Plex Mono",ui-monospace,monospace;word-break:break-word;margin-top:2px}
.sheet{display:grid;grid-template-columns:repeat(auto-fill,minmax(310px,1fr));gap:16px;margin-top:10px}figure{margin:0;background:var(--panel);border:1px solid var(--line);border-radius:10px;overflow:hidden}
figure img{display:block;width:100%;height:auto}figcaption{padding:10px 12px;font-size:13px}figcaption small{display:block;color:var(--muted)}
ul{margin:6px 0 0;padding-left:20px;color:var(--muted)}footer{margin-top:60px;color:var(--muted);font-size:13px}a{color:var(--teal)}`;
  const parts = [`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hard Keel release check</title><style>${css}</style></head><body><main>`,
    `<div class="brand">HARD KEEL</div><h1>Release check: <span class="${r.ok ? "pass" : "fail"}">${r.ok ? "pass" : "fail"}</span></h1><div class="when">${esc(when.replace("T", " ").slice(0, 16))} UTC${run ? ` · ${esc(run)}` : ""}</div>`,
    `<div class="verdict">${r.sections.map((s) => `<div class="card">${esc(s.title)}<b class="${s.ok ? "pass" : "fail"}">${s.ok ? "Pass" : "Fail"}</b><span>${esc(s.line)}<br>${s.rows.filter((x) => x.ok === true).length} passed, ${s.rows.filter((x) => x.ok === false).length} failed</span></div>`).join("")}</div>`];
  if (r.failed.length) parts.push(`<h2 style="border:0;padding:0;margin-top:0">What failed</h2><table>${r.failed.map((f) => `<tr><td class="w fail">FAIL</td><td>${esc(f.section)}${f.group ? `, ${esc(String(f.group).split(":")[0].toLowerCase())}` : ""}: ${esc(f.title)}<small>${esc(f.note)}</small></td></tr>`).join("")}</table>`);
  for (const s of r.sections) {
    parts.push(`<h2>${esc(s.title)}</h2>`);
    if (s.machine) parts.push(`<div class="when" style="margin:0">Tested on ${esc(s.machine.windows)}${s.mode === "candidate" ? " · a candidate that isn't signed into the update file yet" : ""}</div>`);
    let group = null;
    for (const row of s.rows) {
      if (row.group !== group) { if (group !== null) parts.push("</table>"); group = row.group; parts.push(`<h3>${esc(group)}</h3><table>`); }
      parts.push(`<tr><td class="w ${row.ok === null ? "note" : row.ok ? "pass" : "fail"}">${word(row.ok).toUpperCase()}</td><td>${esc(row.title)}${row.note ? `<small>${esc(row.note)}</small>` : ""}</td></tr>`);
    }
    if (group !== null) parts.push("</table>");
    if (s.notes?.length) parts.push(`<h3>Notes</h3><ul>${s.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`);
    if (s.pages?.length) parts.push(`<h3>Every page, as a first-time person sees it</h3><div class="sheet">${s.pages.map((p) => `<figure><a href="${esc(p.file)}"><img loading="lazy" src="${esc(p.file)}" alt="${esc(p.name)}"></a><figcaption>${esc(p.name)}<small>${esc(p.heading || p.note || "")}${p.overflow > 4 ? ` · content runs ${p.overflow}px past the window` : ""}</small></figcaption></figure>`).join("")}</div>`);
  }
  parts.push(`<footer>Made by Hard Keel's release checks. The checks are open to review at github.com/Hard-Keel/downloads. <a href="https://hardkeel.com">hardkeel.com</a></footer></main></body></html>`);
  return parts.join("\n");
}

if (process.argv[1] && /report\.mjs$/.test(process.argv[1].replace(/\\/g, "/"))) {
  const dir = arg("in") || "out";
  const expect = (arg("expect") || "").split(",").map((x) => x.trim()).filter((x) => x && x !== "none");
  const apps = ["benthic", "breakwater"].map((p) => read(dir, `${p}.json`)).filter(Boolean);
  const updateFiles = read(dir, "update-files.json");
  const r = build({ updateFiles, apps, expect });
  if (!updateFiles) { r.ok = false; r.failed.push({ section: "Signed update files", title: "The update-file check produced a result", note: "update-files.json is missing" }); }
  const run = process.env.GITHUB_RUN_ID ? `run ${process.env.GITHUB_RUN_NUMBER} at ${String(process.env.GITHUB_SHA || "").slice(0, 7)}` : "";
  const md = markdown(r, { run });
  writeFileSync(join(dir, "summary.md"), md);
  writeFileSync(join(dir, "report.html"), html(r, { run }));
  writeFileSync(join(dir, "report.json"), JSON.stringify({ ok: r.ok, sections: r.sections.map((s) => ({ id: s.id, title: s.title, ok: s.ok, line: s.line })), failed: r.failed }, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY && existsSync(process.env.GITHUB_STEP_SUMMARY)) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`);
  console.log(md.split("<details>")[0]);
  process.exit(r.ok ? 0 : 1);
}
