// SPDX-License-Identifier: PolyForm-Shield-1.0.0
// Copyright 2026 Hard Keel (https://hardkeel.com)
// Compares two lists of what's on a Windows computer, taken before an install and after the uninstall,
// and sorts everything new into three piles:
//   left behind   Hard Keel's own programs, tasks, shortcuts, registry entries: a failure
//   kept          the person's own settings and saved files, which an uninstall leaves on purpose
//   other         things with no tie to Hard Keel that appeared meanwhile (Windows does its own work)
// Anything named like Hard Keel that isn't on the short "kept" list counts as left behind, so a new
// kind of leftover fails by default instead of slipping through.

/** Names that mark something as Hard Keel's. */
const OURS = /hard[ _-]?keel|breakwater|benthic|keelhaven|migration[ _-]?planner|security risk scanner|com\.hardkeel|hk-(update|release|rel|bw)/i;

/**
 * What an uninstall keeps on purpose: where each app stores the person's settings, and the Documents
 * folder their saved reports go to. Each entry: the place it's in, a test for the name, and why.
 */
export const KEPT = Object.freeze([
  { place: /^AppData\\Roaming$/, name: /^(Breakwater|Benthic|Hard Keel Migration Planner|Hard Keel Security Risk Scanner|hardkeel-[a-z-]+)$/i, why: "the person's settings and results" },
  { place: /^AppData\\Local$/, name: /^(hardkeel-[a-z-]+-updater|Breakwater|Benthic)$/i, why: "the app's own cache" },
  { place: /^Documents$/, name: /^Hard Keel$/i, why: "reports the person saved" },
]);

export const isOurs = (text) => OURS.test(String(text));

/** Everything in `after` that wasn't in `before`, per place. */
export function newEntries(before, after) {
  const out = [];
  for (const [place, list] of Object.entries(after?.places || {})) {
    const had = new Set((before?.places?.[place] || []).map(String));
    for (const item of list || []) if (!had.has(String(item))) out.push({ place, item: String(item) });
  }
  return out;
}

/** Places that only ever hold Hard Keel's own things, whatever the entry is called. */
const OUR_PLACES = /^(Program Files\\Hard Keel|Shortcuts to Hard Keel|Running programs from Hard Keel|Registry keys that point at Hard Keel)/;

/** Sorts new entries into { left, kept, other }. */
export function classify(entries) {
  const left = [], kept = [], other = [];
  for (const e of entries) {
    if (!isOurs(e.item) && !OUR_PLACES.test(e.place)) { other.push(e); continue; }
    const k = KEPT.find((x) => x.place.test(e.place) && x.name.test(e.item));
    if (k) kept.push({ ...e, why: k.why }); else left.push(e);
  }
  return { left, kept, other };
}

/** The whole comparison in one call. */
export function leftovers(before, after) {
  return classify(newEntries(before, after));
}

/** Files that differ between two folder listings ({ files: [{ path, size, sha256 }] }). */
export function treeDiff(a, b) {
  const A = new Map((a?.files || []).map((f) => [f.path.toLowerCase(), f]));
  const B = new Map((b?.files || []).map((f) => [f.path.toLowerCase(), f]));
  const onlyA = [], onlyB = [], changed = [];
  for (const [p, f] of A) { const g = B.get(p); if (!g) onlyA.push(f.path); else if (g.sha256 !== f.sha256 || g.size !== f.size) changed.push(f.path); }
  for (const [p, f] of B) if (!A.has(p)) onlyB.push(f.path);
  return { same: !onlyA.length && !onlyB.length && !changed.length, onlyA, onlyB, changed, count: A.size };
}
