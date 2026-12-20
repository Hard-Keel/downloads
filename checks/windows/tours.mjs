// SPDX-License-Identifier: PolyForm-Shield-1.0.0
// Copyright 2026 Hard Keel (https://hardkeel.com)
// The walk through each app: which buttons to press and where to stop for a picture. The steps follow
// what a first-time person does on a computer that has never run the app. Nothing here signs in to
// anything, buys anything, or looks at any device but the test machine itself.

/** Breakwater: every page in the sidebar, the hacked walk-through, Settings, then one real scan. */
export const breakwater = (exe) => ({
  name: "Breakwater",
  exe,
  window: /\/ui\/index\.html$/,
  steps: [
    { wait: `document.querySelector("nav.side") && document.querySelector("main .page")`, ms: 60_000 },
    { shot: "01-home-first-run", note: "First start, before any scan" },
    { clickText: /^What's shared$/, within: "button", shot: "02-whats-shared", optional: true },
    { click: "nav.side a.brand" },
    { each: `nav.side button[data-page]`, name: (k, id) => `${String(k + 3).padStart(2, "0")}-${id}` },
    { click: "nav.side button.hacked" },
    { shot: "10-think-youve-been-hacked" },
    { click: "nav.side button.gear" },
    { shot: "11-settings" },
    { click: "nav.side a.brand" },
    // Breakwater runs a quiet scan of its own soon after its first start. Let that one finish first.
    { wait: `window.__hk.byText(/^Scan( this computer| again)$/, "main button")`, ms: 10 * 60_000, label: "Breakwater's own first scan finishes" },
    { shot: "12-home-after-its-own-first-scan" },
    // Then one scan pressed by hand, of the test machine only: the network question is answered "Just this computer".
    { clickText: /^Scan( this computer| again)$/, within: "main button", label: "start a scan by hand" },
    { wait: `/home network\\?/i.test(document.querySelector("main")?.innerText || "") || /Scanning|Question \\d|Scan finished/i.test(document.querySelector("main")?.innerText || "")`, ms: 20_000 },
    { shot: "13-scan-network-question" },
    { clickText: /^Just this computer$/, within: "main button", optional: true },
    { wait: `/Question \\d|Scanning|Scan finished/i.test(document.querySelector("main")?.innerText || "")`, ms: 30_000 },
    { shot: "14-scan-running" },
    // Up to four questions come while it scans: skip each, as someone in a hurry would.
    ...[1, 2, 3, 4, 5].map(() => ({ clickText: /^Skip this one/, within: "main button", optional: true, quiet: true, label: "skip a question" })),
    { wait: `/Scan finished/i.test(document.querySelector("main")?.innerText || "")`, ms: 8 * 60_000, label: "the scan finishes" },
    { shot: "15-scan-finished" },
    { clickText: /^Back to Home$/, within: "main button", optional: true },
    { click: "nav.side a.brand" },
    { shot: "16-home-after-scan" },
    { click: `nav.side button[data-page="results"]` },
    { each: `main [data-tab]`, name: (k, id) => `${17 + k}-results-${id}` },
  ],
});

/**
 * Benthic: the welcome page, each step of a check, then a real check of the test machine only
 * ("This computer"). The network, domain and cloud steps are opened for their pictures and skipped,
 * so nothing outside the test machine is touched. The two paid pages need a license and aren't walked.
 */
export const benthic = (exe) => ({
  name: "Benthic",
  exe,
  window: /\/ui\/index\.html$/,
  steps: [
    { wait: `document.querySelector(".welcome [data-action=start]")`, ms: 90_000 },
    { shot: "01-welcome", note: "First start" },
    { click: `[data-action="start"]` },
    { wait: `document.querySelector("[data-action=choose-next]")` },
    // Untick "Your code" (it needs a folder picked by hand); tick the rest so every step shows.
    ...[["code", false], ["network", true], ["host", true], ["domains", true], ["cloud", true]].map(([k, on]) => ({
      run: `(() => { const c = document.querySelector('[data-sel="${k}"]'); if (c && !c.disabled && c.checked !== ${on}) c.click(); })()`, label: `tick ${k}` })),
    { wait: `!document.querySelector("[data-action=choose-next]").disabled` },
    { shot: "02-what-to-check" },
    { click: `[data-action="choose-next"]` },
    { wait: `document.querySelector("#range")`, ms: 30_000 },
    { shot: "03-network-scope" },
    { click: `[data-action="skip-step"]` },
    { wait: `document.querySelector('[data-form="domain"]')` },
    { shot: "04-domains" },
    // With no proved domain, the one button on this page is "Skip this step" (domains-next).
    { click: `[data-action="skip-step"], [data-action="domains-next"]` },
    { wait: `document.querySelector('[data-action="cloud-next"]')`, ms: 90_000, label: "the cloud page finishes looking for tools" },
    { shot: "05-cloud-accounts" },
    // With no account connected, the one button on this page is "Continue without cloud" (cloud-next).
    { click: `[data-action="skip-step"], [data-action="cloud-next"]` },
    { wait: `document.querySelector(".bars")`, ms: 30_000 },
    { shot: "06-checking" },
    { wait: `document.querySelector('[data-action="to-results"]:not([disabled])') || /The check stopped/.test(document.body.innerText)`, ms: 8 * 60_000, label: "the check finishes" },
    { shot: "07-check-finished" },
    { click: `[data-action="to-results"]` },
    { wait: `document.querySelector(".scorebox, .ring")`, ms: 60_000 },
    { shot: "08-results" },
    { click: `[data-action="finding"]`, shot: "09-a-finding-opened", optional: true },
    { click: `.sheethead [data-action="sheet-close"]`, optional: true },
    { click: `[data-action="monitoring"]`, shot: "10-monitoring", optional: true },
    { click: `.sheethead [data-action="sheet-close"]`, optional: true },
    { click: `[data-action="notifications"]`, shot: "11-notifications", optional: true },
  ],
});

export const TOURS = { breakwater, benthic };
