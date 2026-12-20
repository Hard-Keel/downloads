// SPDX-License-Identifier: PolyForm-Shield-1.0.0
// Copyright 2026 Hard Keel (https://hardkeel.com)
// Opens an installed Hard Keel app the way a person would and walks its pages by script, saving a
// picture and the visible words of each one. It talks to the app's window over the debugging port
// every Chromium-based program has, from outside: nothing is added to the app and no test build is
// needed, so the pictures are of the same program people download.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** How often a wait looks again. */
export const LOOK_EVERY_MS = 263;

/** One conversation with a window over its debugging address. */
class Session {
  constructor(wsUrl) { this.wsUrl = wsUrl; this.id = 0; this.waiting = new Map(); this.errors = []; this.console = []; }
  async open() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => { this.ws.addEventListener("open", resolve, { once: true }); this.ws.addEventListener("error", () => reject(new Error("the window's debugging address didn't answer")), { once: true }); });
    this.ws.addEventListener("message", (ev) => {
      let m;
      try { m = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8")); } catch { return; }
      if (m.id && this.waiting.has(m.id)) {
        const { resolve, reject } = this.waiting.get(m.id);
        this.waiting.delete(m.id);
        if (m.error) reject(new Error(m.error.message)); else resolve(m.result);
      } else if (m.method === "Runtime.exceptionThrown") {
        const d = m.params?.exceptionDetails;
        this.errors.push(String(d?.exception?.description || d?.text || "error").split("\n")[0].slice(0, 300));
      } else if (m.method === "Runtime.consoleAPICalled" && m.params?.type === "error") {
        this.console.push((m.params.args || []).map((a) => String(a.value ?? a.description ?? "")).join(" ").split("\n")[0].slice(0, 300));
      }
    });
    await this.send("Runtime.enable");
    await this.send("Page.enable");
    return this;
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.waiting.delete(id)) reject(new Error(`${method} got no answer`)); }, 30_000);
    });
  }
  /** Runs a line of JavaScript in the page and returns its value. */
  async js(expression) {
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(String(r.exceptionDetails.exception?.description || r.exceptionDetails.text).split("\n")[0]);
    return r.result?.value;
  }
  async png() { return Buffer.from((await this.send("Page.captureScreenshot", { format: "png" })).data, "base64"); }
  close() { try { this.ws.close(); } catch {} }
}

/** The app's windows that a script can reach, as { url, title, ws }. */
async function windows(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3_000) });
    return (await r.json()).filter((t) => t.type === "page" && t.webSocketDebuggerUrl).map((t) => ({ url: t.url, title: t.title, ws: t.webSocketDebuggerUrl }));
  } catch { return []; }
}

// Small helpers that run inside the page. Kept as text so they go over the wire as is.
const IN_PAGE = `(() => {
  const vis = (e) => { if (!e) return false; const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
  const byText = (re, sel) => [...document.querySelectorAll(sel || "button, a, [role=button], label")].find((e) => vis(e) && re.test((e.innerText || e.textContent || "").trim()));
  window.__hk = { vis, byText };
})()`;

/**
 * Walks one app. tour: { name, exe, window: RegExp for the main window's address, steps: [...] }.
 * A step is one of:
 *   { shot: "name", note }                     save a picture and the page's words
 *   { click: "css" } / { clickText: /re/, within: "css" }
 *   { wait: "js that turns true", ms }         wait for the page to get somewhere
 *   { run: "js" }                              anything else, in the page
 *   { each: "css", shot: (k, label) => name }  click every match in turn, with a picture after each
 * A step marked optional may fail without failing the walk; its failure is still listed, unless it is
 * also marked quiet.
 * Returns { ok, opened, pages: [{ name, file, title, heading, text, overflow }], problems, errors }.
 */
export async function walk(tour, outDir, { port = 9333, log = () => {} } = {}) {
  mkdirSync(outDir, { recursive: true });
  const result = { ok: false, opened: false, pages: [], problems: [], errors: [], console: [] };
  const child = spawn(tour.exe, [`--remote-debugging-port=${port}`, ...(tour.args || [])], { detached: true, stdio: "ignore" });
  child.on("error", (e) => result.problems.push(`the app didn't start: ${e.message}`));
  child.unref();
  let s = null;
  try {
    // Wait for the main window (a start-up splash may come first).
    let target = null;
    for (let i = 0; i < 240 && !target; i++) {
      target = (await windows(port)).find((w) => tour.window.test(w.url));
      if (!target) await sleep(500);
    }
    if (!target) throw new Error(`no window opened within two minutes (seen: ${(await windows(port)).map((w) => w.url.split("/").pop()).join(", ") || "none"})`);
    s = await new Session(target.ws).open();
    result.opened = true;
    await s.js(IN_PAGE);
    const until = async (cond, ms = 20_000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        try { await s.js(IN_PAGE); if (await s.js(`!!(${cond})`)) return true; } catch {}
        await sleep(LOOK_EVERY_MS);
      }
      throw new Error(`waited ${Math.round(ms / 1000)}s for: ${cond}`);
    };
    const shot = async (name, note = "") => {
      await sleep(700);
      const file = `${name}.png`;
      const png = await s.png();
      writeFileSync(join(outDir, file), png);
      // Width and height sit at fixed places in every PNG file.
      const size = png.length > 24 ? `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}` : "unread";
      const info = await s.js(`(() => {
        const m = document.querySelector("main") || document.body;
        const over = Math.max(0, document.documentElement.scrollHeight - window.innerHeight, m.scrollHeight - m.clientHeight);
        return { title: document.title, heading: (document.querySelector("h1, .hero, .status .t")?.innerText || "").trim().slice(0, 160),
          text: (document.body.innerText || "").replace(/\\n{3,}/g, "\\n\\n").trim().slice(0, 6000), overflow: over, size: window.innerWidth + "x" + window.innerHeight };
      })()`);
      result.pages.push({ name, file, note, ...info, picture: size, bytes: png.length });
      log(`  picture ${name}: ${info.heading || info.title} (${size}, ${Math.round(png.length / 1024)} KB, ${info.text.length} characters of text)`);
    };
    const click = async (step) => {
      const found = step.click
        ? await s.js(`(() => { const e = document.querySelector(${JSON.stringify(step.click)}); if (!e || e.disabled) return false; e.click(); return true; })()`)
        : await s.js(`(() => { const e = window.__hk.byText(${step.clickText.toString()}, ${JSON.stringify(step.within || "")}); if (!e || e.disabled) return false; e.click(); return true; })()`);
      if (!found) throw new Error(`nothing to press for ${step.click || step.clickText}`);
      await sleep(450);
    };
    for (const step of tour.steps) {
      const label = step.label || step.shot || step.click || String(step.clickText || step.wait || step.run || step.each).slice(0, 70);
      try {
        await s.js(IN_PAGE);
        if (step.each) {
          const n = await s.js(`document.querySelectorAll(${JSON.stringify(step.each)}).length`);
          for (let k = 0; k < n; k++) {
            const name = await s.js(`(() => { const e = document.querySelectorAll(${JSON.stringify(step.each)})[${k}]; const t = (e.dataset.page || e.dataset.tab || e.innerText || "").trim().split("\\n")[0]; e.click(); return t; })()`);
            await sleep(600);
            await shot(step.name(k, String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || `item-${k + 1}`));
          }
        } else if (step.click || step.clickText) await click(step);
        else if (step.wait) await until(step.wait, step.ms);
        else if (step.run) await s.js(step.run);
        if (step.shot && !step.each) await shot(step.shot, step.note);
      } catch (e) {
        const line = `${label}: ${e?.message || e}`;
        // A quiet step is one that often has nothing to do, like skipping a question that wasn't asked.
        if (step.optional && step.quiet) continue;
        result.problems.push(step.optional ? `(optional) ${line}` : line);
        log(`  problem at ${line}`);
        if (!step.optional && step.stop !== false) {
          // Save what the window shows where the walk stopped, then stop.
          try { await shot(`stopped-at-${String(label).toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40)}`, "where the walk stopped"); } catch {}
          break;
        }
      }
    }
    result.errors = [...new Set(s.errors)];
    result.console = [...new Set(s.console)].slice(0, 20);
    result.ok = result.opened && result.problems.filter((p) => !p.startsWith("(optional)")).length === 0;
  } catch (e) {
    result.problems.push(String(e?.message || e));
  } finally {
    s?.close();
  }
  return result;
}
