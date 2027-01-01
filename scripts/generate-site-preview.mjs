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
// The real page's own mark and pictures, so the preview can't drift from it.
const mark = source.match(
  /class="docs-brand"[\s\S]*?(<svg[\s\S]*?<\/svg>)/u,
)?.[1];
const glyphs = source.match(
  /<(\w+)[^>]*class="demo-glyph"[^>]*>[\s\S]*?<\/svg>\s*<\/\1>/gu,
);
if (!mark || glyphs?.length !== 4) {
  throw new Error("The built page no longer has the mark and four pictures");
}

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
body { height: 630px; padding: 44px 48px 48px; display: grid; grid-template-rows: auto auto 1fr; }
.brand { display: flex; align-items: center; gap: 12px; font-size: 28px; font-weight: 500; letter-spacing: -.02em; }
.brand svg { width: 34px; }
h1 { margin: 14px 0 30px -6px; font-size: 148px; line-height: .98; letter-spacing: -.055em; font-weight: 500; }
.stage { display: grid; grid-template: 1fr 1fr / 1.15fr 1.15fr .62fr .62fr; gap: 12px; }
.stage > div { position: relative; background: var(--panel); color: var(--quiet); border-radius: 26px; corner-shape: var(--shape-panel); padding: 18px 22px; display: flex; align-items: end; font-size: 26px; letter-spacing: -.03em; line-height: 1; }
.stage > .tall { grid-row: 1 / 3; font-size: 34px; }
.stage > .wide { grid-column: 3 / 5; }
.stage > .site { background: var(--mint); color: var(--on-mint); font-size: 42px; gap: 12px; align-items: baseline; align-content: end; flex-wrap: wrap; }
.stage b { font-size: 150px; line-height: .74; font-weight: 400; letter-spacing: -.06em; }
.stage .demo-glyph { position: absolute; inset: 0; display: grid; place-items: center; }
.stage .demo-glyph svg { width: auto; height: 44px; }
.stage .tall .demo-glyph svg { height: 84px; }
</style></head>
<body><p class="brand">${mark}OpenCookie</p>
<h1>Asleep until yes.</h1>
<div class="stage">
<div class="tall">${glyphs[0]}Video</div>
<div class="tall site"><b>0</b> of 4 awake</div>
<div class="wide">${glyphs[1]}Map</div>
<div>${glyphs[2]}Statistics</div>
<div>${glyphs[3]}Ads</div>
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
