#!/usr/bin/env node
/* global document, window -- used inside page.evaluate() callbacks, which run in the browser */
// Accessibility check: axe-core (WCAG 2.x A/AA rules) on every route in headless Chrome, against
// a server with the production headers (`npm run preview`). Optionally saves screenshots.
//
//   npm run build && npm run preview -- --port 4173 --strictPort &
//   node scripts/a11y-check.mjs http://localhost:4173            # axe only
//   node scripts/a11y-check.mjs http://localhost:4173 --shots .review   # + screenshots
//
// Uses playwright-core with the system Chrome (CHROME=/path overrides). Exits 1 on any
// violation. Also drives the map with the keyboard (focus, arrow keys, Enter) and checks that the
// tooltip and the selection appear.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "playwright-core";

const args = process.argv.slice(2);
const base = args.find((a) => a.startsWith("http")) ?? "http://localhost:4173";
const shotsIdx = args.indexOf("--shots");
const shots = shotsIdx >= 0 ? args[shotsIdx + 1] : null;
const ROUTES = [
  "/",
  "/methodology",
  "/map",
  "/map?year=1985&metric=upper&county=22071",
  "/map?year=2026&metric=dollars",
  "/map?view=period&period=2020-26&metric=upper",
  "/map?view=year&year=2026",
  "/disasters",
  "/disasters?state=TX&sort=total_paid",
  "/disasters/4332",
  "/undeclared-floods",
  "/undeclared-floods?declared=1&early=1",
  "/undeclared-floods?state=LA&early=1",
  "/no-such-page",
];
const VIEWPORTS = { desktop: { width: 1280, height: 900 }, mobile: { width: 375, height: 812 } };

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", headless: true });
let failed = false;
if (shots) mkdirSync(shots, { recursive: true });
const slug = (r) => (r === "/" ? "home" : r.slice(1).replace(/[^a-z0-9]+/gi, "_"));

for (const scheme of ["light", "dark"]) {
  for (const [vpName, vp] of Object.entries(VIEWPORTS)) {
    const ctx = await browser.newContext({ viewport: vp, colorScheme: scheme, deviceScaleFactor: vpName === "mobile" ? 2 : 1 });
    for (const r of ROUTES) {
      const page = await ctx.newPage();
      const errors = [];
      page.on("console", (m) => ["error", "warning"].includes(m.type()) && errors.push(`console.${m.type()}: ${m.text()}`));
      page.on("pageerror", (e) => errors.push(`exception: ${e.message}`));
      await page.goto(base + r, { waitUntil: "networkidle" });
      await page.waitForTimeout(600);
      // Horizontal overflow of the page (tables scroll inside their own regions).
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      // axe once per route and scheme (desktop and mobile both: reflow issues differ).
      const res = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
      const v = res.violations;
      const tag = `${scheme}/${vpName} ${r}`;
      if (v.length || errors.length || overflow > 1) {
        failed = true;
        console.log(`✗ ${tag}`);
        for (const x of v) console.log(`    axe ${x.id} (${x.impact}): ${x.help} — ${x.nodes.length} node(s): ${x.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
        for (const e of errors) console.log(`    ${e}`);
        if (overflow > 1) console.log(`    page scrolls horizontally by ${overflow}px`);
      } else {
        console.log(`✓ ${tag} (axe: ${res.passes.length} rules passed, 0 violations)`);
      }
      if (shots) await page.screenshot({ path: join(shots, `${slug(r)}.${vpName}.${scheme}.png`), fullPage: true });
      await page.close();
    }
    await ctx.close();
  }
}

// Keyboard drive of the map.
{
  const ctx = await browser.newContext({ viewport: VIEWPORTS.desktop });
  const page = await ctx.newPage();
  await page.goto(`${base}/map?year=2017`, { waitUntil: "networkidle" });
  await page.waitForTimeout(500);
  await page.focus("canvas");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  const tip = await page.locator(".map-tip").textContent().catch(() => null);
  const live = await page.locator(".county-map [aria-live]").textContent();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(200);
  const url = page.url();
  const panel = await page.locator(".county-panel").count();
  const ok = !!tip && live.length > 0 && /county=\d{5}/.test(url) && panel === 1;
  console.log(`${ok ? "✓" : "✗"} map keyboard: tooltip "${(tip ?? "").slice(0, 60)}…", live "${live.slice(0, 60)}", url ${url.replace(base, "")}`);
  if (shots) await page.screenshot({ path: join(shots, "map_keyboard.desktop.light.png") });
  // Slider: keyboard on the range input.
  await page.focus('input[type="range"]');
  await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(300);
  const y = new URL(page.url()).searchParams.get("year");
  console.log(`${y === "2016" ? "✓" : "✗"} slider keyboard: ArrowLeft -> year ${y}`);
  if (!ok || y !== "2016") failed = true;
  await ctx.close();
}

await browser.close();
process.exit(failed ? 1 : 0);
