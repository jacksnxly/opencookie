/* global document */
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "@playwright/test";
import { serve } from "./verify-docs-look.mjs";

const site = resolve(import.meta.dirname, "../apps/site");
const dist = join(site, "dist");
const source = await readFile(join(dist, "index.html"), "utf8");
const sheets = [...source.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/gu)];
const fonts = [...source.matchAll(/<link\b[^>]*as="font"[^>]*>/gu)];

const server = await serve(dist);
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 630 },
  });
  await page.route(server.origin + "/preview-art", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html>
<html lang="en" data-theme="light"><head><meta charset="utf-8">
${[...sheets, ...fonts].map(([tag]) => tag).join("\n")}
<style>
body { padding: 46px; }
.brand { display: flex; align-items: center; gap: 12px; font-size: 24px; font-weight: 600; }
.brand img { width: 34px; }
h1 { margin: 20px 0 32px; font-size: 136px; line-height: .96; letter-spacing: -.075em; font-weight: 500; }
.panels { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; }
.panels > div { background: var(--panel); border-radius: var(--radius-panel); padding: 22px; min-height: 225px; display: grid; align-content: space-between; }
.panels > div:nth-child(2) { background: var(--mint); color: var(--on-mint); }
.panels span { font: 16px var(--sl-font-mono), monospace; }
.panels strong { font-size: 40px; font-weight: 500; letter-spacing: -.06em; line-height: 1; }
.panels b { font-size: 100px; line-height: .9; font-weight: 500; letter-spacing: -.08em; }
</style></head>
<body><p class="brand"><img src="/favicon.svg" alt="">OpenCookie</p>
<h1>Asleep until yes.</h1>
<div class="panels">
<div><span>player.js · asleep</span><strong>Video</strong></div>
<div><span>Your site · always on</span><strong><b>0</b> of 4 awake</strong></div>
<div><span>map.js · asleep</span><strong>Map</strong></div>
<div><span>analytics.js · asleep</span><strong>Statistics</strong></div>
</div></body></html>`,
    }),
  );
  await page.goto(server.origin + "/preview-art");
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(site, "public/preview.png") });
} finally {
  await browser.close();
  server.close();
}
