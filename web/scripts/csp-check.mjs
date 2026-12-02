#!/usr/bin/env node
// CSP check: load pages from a server that sends the production CSP (`npm run preview`) in
// headless Chrome and report console errors, CSP violations and failed requests.
//
//   npm run build && npm run preview -- --port 4173 --strictPort &
//   node scripts/csp-check.mjs http://localhost:4173 / /methodology /map /no-such-page
//
// Exits 1 if any page logged an error or a CSP violation. Uses the Chrome DevTools Protocol
// over Node's built-in WebSocket; CHROME=/path/to/chrome overrides the browser.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [base = "http://localhost:4173", ...paths] = process.argv.slice(2);
const pages = paths.length ? paths : ["/", "/methodology"];
const chrome = process.env.CHROME ?? "google-chrome";
const profile = mkdtempSync(join(tmpdir(), "csp-check-"));
const port = 9300 + Math.floor(Math.random() * 500);

const proc = spawn(
  chrome,
  ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, "about:blank"],
  { stdio: "ignore" },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function wsUrl() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      return (await r.json()).webSocketDebuggerUrl;
    } catch {
      await sleep(200);
    }
  }
  throw new Error("Chrome did not start");
}

let nextId = 1;
const pending = new Map();
const listeners = [];
function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.onopen = () => resolve(ws);
    ws.onerror = reject;
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
      } else if (msg.method) {
        listeners.forEach((l) => l(msg));
      }
    };
  });
}
function send(ws, method, params = {}, sessionId) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params, sessionId }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
}

let failed = false;
try {
  const ws = await connect(await wsUrl());
  for (const path of pages) {
    const { targetId } = await send(ws, "Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send(ws, "Target.attachToTarget", { targetId, flatten: true });
    const problems = [];
    const onMsg = (m) => {
      if (m.sessionId !== sessionId) return;
      if (m.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(m.params.type)) {
        problems.push(`console.${m.params.type}: ${m.params.args.map((a) => a.value ?? a.description).join(" ")}`);
      } else if (m.method === "Runtime.exceptionThrown") {
        problems.push(`exception: ${m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text}`);
      } else if (m.method === "Log.entryAdded" && ["error", "warning"].includes(m.params.entry.level)) {
        problems.push(`${m.params.entry.source}/${m.params.entry.level}: ${m.params.entry.text}`);
      } else if (m.method === "Network.loadingFailed" && !m.params.canceled) {
        problems.push(`request failed: ${m.params.errorText} ${m.params.blockedReason ?? ""}`);
      }
    };
    listeners.push(onMsg);
    await send(ws, "Runtime.enable", {}, sessionId);
    await send(ws, "Log.enable", {}, sessionId);
    await send(ws, "Network.enable", {}, sessionId);
    await send(ws, "Page.enable", {}, sessionId);
    // Record securitypolicyviolation events too (DevTools-injected scripts bypass the CSP).
    await send(ws, "Page.addScriptToEvaluateOnNewDocument", {
      source: "window.__csp=[];document.addEventListener('securitypolicyviolation',e=>window.__csp.push(e.violatedDirective+' '+(e.blockedURI||'inline')+' '+(e.sample||'')));",
    }, sessionId);
    await send(ws, "Page.navigate", { url: base + path }, sessionId);
    await sleep(3000); // load, fetch data, render the chart
    // Hover across the first chart or map so pointer-driven tooltips render under the CSP too.
    const box = await send(ws, "Runtime.evaluate", {
      expression: "(()=>{const s=document.querySelector('.plot-chart svg, .county-map canvas');if(!s)return null;const r=s.getBoundingClientRect();s.scrollIntoView();const q=s.getBoundingClientRect();return JSON.stringify([q.left,q.top,q.width,q.height])})()",
      returnByValue: true,
    }, sessionId);
    let tips = 0;
    if (box.result.value) {
      const [x, y, w, h] = JSON.parse(box.result.value);
      for (let i = 1; i <= 8; i++) {
        await send(ws, "Input.dispatchMouseEvent", {
          type: "mouseMoved", x: x + (w * i) / 9, y: y + (h * i) / 9,
        }, sessionId);
        await sleep(80);
        const t = await send(ws, "Runtime.evaluate", {
          expression: "document.querySelectorAll('.plot-chart [aria-label=tip] text, .plot-chart g[aria-label=tip] path, .map-tip').length",
          returnByValue: true,
        }, sessionId);
        tips = Math.max(tips, t.result.value);
      }
    }
    const { result } = await send(ws, "Runtime.evaluate", {
      expression: "JSON.stringify({csp: window.__csp, title: document.title, h1: document.querySelector('h1')?.textContent, svgs: document.querySelectorAll('svg').length, styles: document.querySelectorAll('style').length, rows: document.querySelectorAll('tbody tr').length})",
      returnByValue: true,
    }, sessionId);
    const page = JSON.parse(result.value);
    for (const v of page.csp) problems.push(`CSP violation: ${v}`);
    console.log(`${path}: title="${page.title}" h1="${page.h1}" svg=${page.svgs} <style>=${page.styles} table-rows=${page.rows} tooltip-nodes=${tips}`);
    if (problems.length) {
      failed = true;
      for (const p of problems) console.log(`  ✗ ${p}`);
    } else {
      console.log("  ✓ no console errors, CSP violations or failed requests");
    }
    listeners.splice(listeners.indexOf(onMsg), 1);
    await send(ws, "Target.closeTarget", { targetId });
  }
  ws.close();
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  proc.kill();
  await sleep(300);
  rmSync(profile, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
