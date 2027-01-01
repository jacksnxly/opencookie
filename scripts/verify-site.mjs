/* global document, getComputedStyle, innerWidth, CSS, window */
import assert from "node:assert/strict";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { parseArgs } from "node:util";
import { chromium, firefox, webkit } from "@playwright/test";
import { collectInternalLinkIssues } from "./verify-docs-lib.mjs";
import {
  inspectHtml,
  parsePagesHeaders,
  verifyDropInRecord,
  verifyInstallCommands,
  verifyPageHeaders,
  verifyRobots,
} from "./site-contracts.mjs";
import { readPinnedDropIn } from "./site-drop-in-cache.mjs";
import {
  verifyFocusOrder,
  verifyPaintedSquares,
  verifySystemTheme,
} from "./site-browser-contracts.mjs";
import { cinemaGlyphs } from "./site-font-cmap.mjs";
import { serve } from "./verify-docs-look.mjs";
import * as look from "./verify-docs-look-lib.mjs";

const origin = "https://opencookie.dev";
const docsOrigin = "https://docs.opencookie.dev";
const root = resolve(import.meta.dirname, "..");
const defaultDist = join(root, "apps/site/dist");
const widths = [320, 360, 390, 768, 1024, 1440, 1920];
const integer = (value) => Number.isSafeInteger(value) && value > 0;
const shortDate = (value) =>
  new Intl.DateTimeFormat("en-GB", {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(new Date(value));
const format = (count) => count.toLocaleString("en-US");
const kb = (bytes) => (bytes / 1000).toFixed(1);

function validDate(value) {
  return (
    /^\d{4}-\d{2}-\d{2}$/u.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}

export function validateFacts(facts, release) {
  assert.match(facts.version, /^\d+\.\d+\.\d+$/u, "Invalid release version");
  assert.equal(
    facts.version,
    release.version,
    "Landing page release version differs from CDN pin",
  );
  assert.ok(integer(release.gzipBytes), "Missing recorded gzip bytes");
  assert.match(
    facts.cliVersion ?? "",
    /^\d+\.\d+\.\d+$/u,
    "Invalid release CLI version",
  );
  assert.match(facts.commit, /^[a-f0-9]{40}$/u, "Invalid release commit");
  assert.ok(validDate(facts.date), "Invalid release date");
  for (const [label, evidence] of Object.entries({
    unit: facts.unitTests,
    browser: facts.browserRuns,
  })) {
    assert.ok(integer(evidence.count), `Invalid ${label} count`);
    assert.ok(validDate(evidence.date), `Invalid ${label} date`);
    assert.match(
      evidence.run,
      /^https:\/\/github\.com\/jacksnxly\/opencookie\/actions\/runs\/\d+$/u,
      `Invalid ${label} run link`,
    );
  }
  assert.equal(
    facts.unitTests.run,
    facts.browserRuns.run,
    "Unit and browser totals must come from the same GitHub run",
  );
  assert.equal(
    facts.unitTests.date,
    facts.browserRuns.date,
    "Unit and browser totals must have the same run date",
  );
}

export function verifySquares(html, count) {
  inspectHtml(html, (doc) => {
    const svg = doc.querySelector("svg[aria-label*='squares']");
    assert.ok(svg, "Missing square pattern");
    assert.equal(
      svg.getAttribute("aria-label"),
      `${format(count)} squares, one per unit test`,
    );
    const pattern = svg.querySelector("pattern#unit-square");
    assert.ok(pattern, "Missing unit square tile");
    const tile = 10;
    assert.deepEqual(
      Object.fromEntries(
        [...pattern.attributes].map(({ name, value }) => [name, value]),
      ),
      {
        id: "unit-square",
        width: "10",
        height: "10",
        patternUnits: "userSpaceOnUse",
      },
      "Wrong square tile",
    );
    assert.equal(pattern.children.length, 1, "Each tile must have one square");
    const square = pattern.firstElementChild;
    assert.equal(square.localName, "rect", "Each tile must draw one square");
    assert.deepEqual(
      Object.fromEntries(
        [...square.attributes].map(({ name, value }) => [name, value]),
      ),
      {
        width: "7",
        height: "7",
        fill: "currentColor",
      },
      "Wrong visible square mark",
    );
    const [x, y, width, height] = svg
      .getAttribute("viewBox")
      .split(/\s+/u)
      .map(Number);
    assert.ok(
      x === 0 && y === 0 && width > 0 && width % tile === 0,
      "Invalid square viewBox",
    );
    const cols = width / tile;
    const fullRows = Math.floor(count / cols);
    const rest = count % cols;
    assert.equal(
      height,
      (fullRows + Number(rest > 0)) * tile,
      "Incorrect square rows",
    );
    const fields = [...svg.children].filter(
      (element) => element.localName !== "defs",
    );
    assert.equal(
      fields.length,
      1 + Number(rest > 0),
      "Incorrect square field count",
    );
    const expected = [[width, fullRows * tile, 0]];
    if (rest) expected.push([rest * tile, tile, fullRows * tile]);
    for (const [index, rectangle] of fields.entries()) {
      assert.equal(
        rectangle.localName,
        "rect",
        "Square field must be a rectangle",
      );
      assert.equal(
        rectangle.getAttribute("fill"),
        "url(#unit-square)",
        "Square field must use the tile",
      );
      assert.equal(
        Number(rectangle.getAttribute("x")),
        0,
        "Square field must start on the left",
      );
      assert.deepEqual(
        ["width", "height", "y"].map((key) =>
          Number(rectangle.getAttribute(key)),
        ),
        expected[index],
        "Wrong number or position of squares",
      );
    }
  });
}

export function verifyNumbers(doc, facts, release, { host, geist, licence }) {
  const expected = {
    version: facts.version,
    "release-date": shortDate(facts.date),
    "unit-tests": format(facts.unitTests.count),
    "unit-date": shortDate(facts.unitTests.date),
    "browser-runs": format(facts.browserRuns.count),
    "browser-date": shortDate(facts.browserRuns.date),
    requests: "0",
    "gzip-rounded": `${Math.round(release.gzipBytes / 1000)} KB`,
    "gzip-bytes": `${format(release.gzipBytes)} bytes`,
    "gzip-kb": `${kb(release.gzipBytes)} KB`,
    "host-kb": `${kb(host)} KB`,
    "geist-kb": `${kb(geist)} KB`,
    "fonts-total": `${format(host)} + ${format(geist)} = ${format(host + geist)} bytes`,
    licence,
  };
  for (const [key, value] of Object.entries(expected)) {
    const nodes = doc.querySelectorAll(`[data-fact="${key}"]`);
    assert.equal(nodes.length, 1, `Expected one built fact for ${key}`);
    assert.equal(
      nodes[0].textContent.trim(),
      value,
      `Wrong built fact for ${key}`,
    );
  }
  for (const [prefix, evidence] of [
    ["unit", facts.unitTests],
    ["browser", facts.browserRuns],
  ]) {
    const date = doc.querySelector(`time[data-fact="${prefix}-date"]`);
    assert.equal(
      date?.getAttribute("datetime"),
      evidence.date,
      `Wrong built ${prefix} date`,
    );
    assert.equal(
      date?.closest("a")?.getAttribute("href"),
      evidence.run,
      `Wrong built ${prefix} run link`,
    );
  }
  assert.equal(
    doc.querySelector('[data-fact="release-date"]').getAttribute("datetime"),
    facts.date,
  );
  assert.equal(
    doc
      .querySelector('[data-fact="requests"]')
      .closest("a")
      .getAttribute("href"),
    "https://github.com/jacksnxly/opencookie/blob/main/tests/e2e/contracts/own-requests.spec.ts",
    "Requests evidence must link to the browser contract on main",
  );
  assert.match(
    doc.querySelector('[data-fact="licence"]').closest("a").href,
    /\/LICENSE$/u,
  );
}

export function verifyHead(doc, canonical) {
  const attr = (selector, name = "content") =>
    doc.head.querySelector(selector)?.getAttribute(name);
  const title = doc.title;
  const description = attr('meta[name="description"]');
  assert.match(title, /OpenCookie/u);
  assert.ok(
    description && description.length >= 50,
    "Missing landing page description",
  );
  assert.equal(
    attr('link[rel="canonical"]', "href"),
    canonical,
    "Wrong canonical",
  );
  assert.equal(attr('link[rel="icon"]', "href"), "/favicon.svg");
  assert.match(attr('meta[name="theme-color"]') ?? "", /^#[a-f0-9]{3,6}$/iu);
  for (const [key, value] of Object.entries({
    type: "website",
    title,
    description,
    url: canonical,
    image: `${origin}/preview.png`,
    "image:width": "1200",
    "image:height": "630",
    "image:alt": "OpenCookie. Asleep until yes.",
  })) {
    assert.equal(attr(`meta[property="og:${key}"]`), value, `Wrong og:${key}`);
  }
  for (const [key, value] of Object.entries({
    card: "summary_large_image",
    title,
    description,
    image: `${origin}/preview.png`,
    "image:alt": "OpenCookie. Asleep until yes.",
  })) {
    assert.equal(
      attr(`meta[name="twitter:${key}"]`),
      value,
      `Wrong twitter:${key}`,
    );
  }
  assert.equal(doc.querySelectorAll("h1").length, 1, "Expected a single h1");
}

export function verifyHosts(file, source) {
  const text = source
    .replace(/<a\b[^>]*>/giu, (tag) =>
      tag.replace(/\s+href=["'][^"']*["']/iu, ""),
    )
    .replaceAll("http://www.w3.org/2000/svg", "")
    .replaceAll("http://www.sitemaps.org/schemas/sitemap/0.9", "");
  // Third-party font licences contain attribution links in plain text.
  if (/^fonts\/OFL-[\w-]+[.]txt$/u.test(file)) return;
  for (const [url] of text.matchAll(/(?:https?:)?\/\/[\w.-]+(?::\d+)?/gu)) {
    assert.equal(
      new URL(url, origin).origin,
      origin,
      `Foreign host in ${file}: ${url}`,
    );
  }
}

export async function verifyDocsLinks(links, docsDist) {
  for (const href of new Set(links)) {
    const url = new URL(href, origin);
    assert.equal(
      url.origin,
      docsOrigin,
      `Docs link must use ${docsOrigin}: ${href}`,
    );
    assert.ok(
      href.startsWith(docsOrigin + "/"),
      `Docs link must be absolute: ${href}`,
    );
    const name = decodeURIComponent(url.pathname).replace(/^\//u, "");
    const path = name.endsWith(".html") ? name : join(name, "index.html");
    const html = await readFile(join(docsDist, path), "utf8").catch(() => null);
    assert.ok(html, `Missing docs link ${href}`);
    if (url.hash) {
      const fragment = decodeURIComponent(url.hash.slice(1));
      assert.ok(
        inspectHtml(html, (doc) => doc.getElementById(fragment) !== null),
        `Missing docs fragment ${href}`,
      );
    }
  }
}

export function verifyPreview(png) {
  assert.equal(
    png.subarray(0, 8).toString("hex"),
    "89504e470d0a1a0a",
    "Preview is not a PNG",
  );
  assert.equal(
    png.toString("ascii", 12, 16),
    "IHDR",
    "Missing preview image dimensions",
  );
  assert.equal(png.readUInt32BE(16), 1200, "Wrong preview width");
  assert.equal(png.readUInt32BE(20), 630, "Wrong preview height");
}

export function verifyNoArrowGlyphs(doc) {
  assert.doesNotMatch(
    doc.body.textContent,
    /[\u2190-\u21ff]/u,
    "An arrow glyph remains in the built text",
  );
}

export function verifyPageTypography(html, tokens, font) {
  inspectHtml(html, (doc) => {
    const shown = [...doc.querySelectorAll(".look-values span code")]
      .map((code) => code.textContent.trim())
      .sort();
    assert.deepEqual(
      shown,
      tokens,
      "Theme tokens differ from the published drop-in",
    );
    verifyNoArrowGlyphs(doc);
    const glyphs = cinemaGlyphs(font);
    const samples = doc.querySelectorAll(
      '[data-cinema-type], [data-look="cinema"] .oc-bar-title',
    );
    assert.ok(samples.length > 0, "Missing Fraunces titles");
    for (const sample of samples) {
      for (const char of sample.textContent.trim().replace(/\s+/gu, " ")) {
        assert.ok(
          glyphs.has(char),
          `Fraunces subset is missing ${char} in “${sample.textContent}”`,
        );
      }
    }
  });
}

export function verifyCaptionSizes(captions, width) {
  const minimum = width >= 768 ? 15 : 14;
  for (const { label, size } of captions)
    assert.ok(
      size >= minimum,
      `Caption “${label}” is ${size} px, expected at least ${minimum} px`,
    );
}

const captionSelector = [
  ".site-footer",
  ".site-footer p",
  ".site-footer a",
  ".site-header .docs-header a",
  ".demo-label",
  ".hero .oc-bar-description",
  ".hero .oc-btn--dismiss",
  ".hero .oc-link",
  ".look-values code",
  ".looks .oc-bar-description",
  ".looks .oc-btn:not(.oc-btn--dismiss)",
  ".looks .oc-link",
  ".release-note",
  ".test-head > span",
  ".browser-runs > span",
  ".request-columns span",
  ".request-bottom .with-arrow",
  ".weight-intro a > span",
  ".font-total",
  ".optout-note",
  ".cinema-mast span",
  ".cinema-state",
  ".cinema-poster > span",
  ".cinema-programme time",
  ".cinema-programme li > p",
].join(", ");

async function verifyLookContrast(page) {
  const contrast = await page.locator(".looks .oc-bar").evaluateAll((bars) => {
    const ctx = document.createElement("canvas").getContext("2d");
    const luminance = (color) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data).map(
        (value) => {
          const srgb = value / 255;
          return srgb <= 0.04045
            ? srgb / 12.92
            : ((srgb + 0.055) / 1.055) ** 2.4;
        },
      );
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    return bars.flatMap((bar) =>
      [
        ...bar.querySelectorAll(
          ".oc-bar-title, .oc-bar-description, .oc-btn:not(.oc-btn--dismiss), .oc-link",
        ),
      ].map((item) => {
        const style = getComputedStyle(item);
        const background = item.matches(".oc-btn")
          ? style.backgroundColor
          : getComputedStyle(bar).backgroundColor;
        const tones = [luminance(style.color), luminance(background)];
        return {
          label: item.textContent.trim(),
          ratio: (Math.max(...tones) + 0.05) / (Math.min(...tones) + 0.05),
        };
      }),
    );
  });
  for (const { label, ratio } of contrast)
    assert.ok(
      ratio >= 4.5,
      `Preview text “${label}” contrast is ${ratio.toFixed(2)}:1`,
    );
}

async function validateBuild(dist, docsDist) {
  const [facts, release, html, licenceText, sitemap, robots, preview] =
    await Promise.all([
      readFile(join(root, "apps/site/facts.json"), "utf8").then(JSON.parse),
      readFile(join(root, "apps/docs/released-cdn.json"), "utf8").then(
        JSON.parse,
      ),
      readFile(join(dist, "index.html"), "utf8"),
      readFile(join(root, "LICENSE"), "utf8"),
      readFile(join(dist, "sitemap.xml"), "utf8"),
      readFile(join(dist, "robots.txt"), "utf8"),
      readFile(join(dist, "preview.png")),
    ]);
  validateFacts(facts, release);
  verifySquares(html, facts.unitTests.count);
  verifyPageTypography(
    html,
    release.tokens,
    await readFile(join(dist, "fonts/fraunces-cinema.woff")),
  );
  verifyPreview(preview);
  assert.deepEqual(
    [...sitemap.matchAll(/<loc>(.*?)<\/loc>/gu)].map((match) => match[1]),
    [`${origin}/`],
    "Wrong sitemap routes",
  );
  const proof = await readFile(
    join(root, "tests/e2e/contracts/own-requests.spec.ts"),
    "utf8",
  );
  assert.match(
    proof,
    /test\(\s*"TEST-OWN-REQUESTS The drop-in makes no requests of its own"/u,
    "Missing request-count browser contract",
  );
  verifyRobots(robots, origin);
  const bytes = await readPinnedDropIn(root, release);
  verifyDropInRecord(release, bytes);
  console.log(
    bytes
      ? "Release gzip size and tokens match the locally available checksum-pinned bytes."
      : "Pinned drop-in is unavailable locally. Checked the release record shape only.",
  );
  const docsLinks = [];
  let transfer = 0;
  let host;
  let geist;
  for (const file of await readdir(dist, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!file.isFile()) continue;
    const absolute = join(file.parentPath, file.name);
    const relative = absolute.slice(dist.length + 1);
    const bytes = await readFile(absolute);
    const font =
      /^(host-grotesk|geist-mono)-latin-wght-normal\..+\.woff2$/u.exec(
        file.name,
      );
    if (font?.[1] === "host-grotesk") host = bytes.length;
    if (font?.[1] === "geist-mono") geist = bytes.length;
    if (/\.(?:html|css|js|mjs|json|txt|svg|xml)$/u.test(file.name)) {
      verifyHosts(relative, bytes.toString("utf8"));
    }
    if (
      ![
        "404.html",
        "preview.png",
        "robots.txt",
        "sitemap.xml",
        "_headers",
      ].includes(relative) &&
      !/^fonts\/OFL-[\w-]+[.]txt$/u.test(relative)
    ) {
      transfer += Math.min(gzipSync(bytes).length, bytes.length);
    }
    if (!file.name.endsWith(".html")) continue;
    inspectHtml(bytes.toString("utf8"), (doc) => {
      verifyNoArrowGlyphs(doc);
      verifyHead(doc, `${origin}/${relative === "index.html" ? "" : relative}`);
      for (const a of doc.querySelectorAll("a[href], area[href]")) {
        const href = a.getAttribute("href");
        const url = new URL(href, origin);
        if (url.hostname === new URL(docsOrigin).hostname) docsLinks.push(href);
        if (
          url.origin === origin &&
          url.pathname.startsWith("/getting-started/")
        )
          assert.fail(`Guide must link to the docs host: ${href}`);
      }
    });
  }
  assert.ok(host && geist, "Missing served font bytes");
  const licence = /^MIT License\b/u.test(licenceText) ? "MIT" : undefined;
  inspectHtml(html, (doc) =>
    verifyNumbers(doc, facts, release, { host, geist, licence }),
  );
  const docsHome = await readFile(join(docsDist, "index.html"), "utf8");
  verifyInstallCommands(docsHome, facts.cliVersion, 1);
  verifyInstallCommands(html, facts.cliVersion, 2);
  assert.ok(docsLinks.length >= 10, "Missing framework or section links");
  await verifyDocsLinks(docsLinks, docsDist);
  assert.deepEqual(await collectInternalLinkIssues(dist, origin), []);
  assert.ok(
    transfer < 250000,
    `Gzip transfer budget exceeded: ${transfer} bytes`,
  );
  console.log(
    `Site facts, links and metadata verified. Transfer ceiling ${transfer} bytes including all fonts and demo assets.`,
  );
}

export async function siteHeaders(dist) {
  const [source, shared] = await Promise.all([
    readFile(join(dist, "_headers"), "utf8"),
    readFile(join(root, "apps/docs/public/_headers"), "utf8"),
  ]);
  const headers = parsePagesHeaders(source);
  const sharedHeaders = parsePagesHeaders(shared);
  for (const path of ["/", "/404.html", "/unknown/"]) {
    const url = new URL(path, origin).href;
    verifyPageHeaders(headers, url, sharedHeaders(url));
  }
  return (path) => headers(new URL(path, origin).href);
}

async function browserPage(browser, server, engine, width, mode, checkFocus) {
  const context = await browser.newContext({
    viewport: { width, height: width < 600 ? 844 : 960 },
    colorScheme: mode,
    reducedMotion: "reduce",
  });
  const errors = [];
  const page = await context.newPage();
  const network = await look.watch(page, mode, server.origin, errors);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    if (
      response.status() >= 400 &&
      new URL(response.url()).origin === server.origin
    )
      errors.push(
        `Same-origin response ${response.status()} for ${response.url()}`,
      );
  });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      console.error("Site CSP", event.violatedDirective, event.blockedURI);
    });
  });
  page.on("console", (message) => {
    if (message.text().startsWith("Site CSP")) errors.push(message.text());
  });
  try {
    const early = await look.captureStageBeforeRuntime(
      page,
      () => page.goto(server.origin),
      { section: "#install", settleFonts: false },
    );
    await look.choice(page, false).waitFor();
    await look.idle(page);
    errors.push(
      ...(await look.demo(page, network.files, false, "before decision")),
    );
    assert.equal(await page.locator("html").getAttribute("data-theme"), mode);
    const supportsG2 = await page.evaluate(() =>
      CSS.supports("corner-shape", "superellipse(1.6)"),
    );
    if (supportsG2) errors.push(...(await look.inspectBoxes(page)).issues);
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "Horizontal scrolling",
    );
    const looks = await page.locator(".window-look").evaluateAll((cards) =>
      cards.map((card) => ({
        y: card.getBoundingClientRect().y,
        readable: [
          ...card.querySelectorAll(
            ".oc-btn:not(.oc-btn--dismiss), .oc-bar-description, .oc-link",
          ),
        ].every(
          (el) =>
            parseFloat(getComputedStyle(el).fontSize) >= 14 &&
            (!el.matches(".oc-btn") || el.getBoundingClientRect().height >= 44),
        ),
      })),
    );
    assert.equal(looks.length, 4);
    assert.ok(
      looks.every((card) => card.readable),
      "A colour look is too small",
    );
    if (width === 360 || width === 390)
      assert.deepEqual(
        looks.map((card) => card.y === looks[0].y),
        [true, true, false, false],
      );
    verifyCaptionSizes(
      await page.locator(captionSelector).evaluateAll((nodes) =>
        nodes
          .filter((node) => node.getClientRects().length > 0)
          .map((node) => ({
            label: node.textContent.trim(),
            size: parseFloat(getComputedStyle(node).fontSize),
          })),
      ),
      width,
    );
    const cinemaTitleLines = await page
      .locator('[data-look="cinema"] .oc-bar-title')
      .evaluate((title) => {
        const range = document.createRange();
        range.selectNodeContents(title);
        return new Set(
          [...range.getClientRects()]
            .filter((rect) => rect.width > 0)
            .map((rect) => Math.round(rect.top)),
        ).size;
      });
    assert.equal(
      cinemaTitleLines,
      2,
      "The cinema window title must stay on two lines",
    );
    await verifyLookContrast(page);
    errors.push(...(await look.axe(page)));
    if (engine === "chromium") await verifyPaintedSquares(page);
    if (checkFocus) errors.push(...(await verifyFocusOrder(page)));
    await page.evaluate(() => document.activeElement?.blur());
    await page.evaluate(() => window.scrollTo(0, 0));
    const first = await look.stage(page);
    assert.ok(early, "Did not capture the stage before JavaScript");
    assert.ok(
      Math.abs(first.height - early.height) <= 1,
      "The stage changed when JavaScript mounted",
    );
    const accept = look.choice(page, true);
    await accept.evaluate((button) => button.click());
    errors.push(...(await look.demo(page, network.files, true, "Accept all")));
    await look.idle(page);
    errors.push(...(await look.jump(page, first)));
    const cls = await page.evaluate(() =>
      PerformanceObserver.supportedEntryTypes.includes("layout-shift")
        ? globalThis.lookCLS
        : null,
    );
    if (cls !== null) assert.ok(cls < 0.02, `CLS ${cls} exceeds 0.02`);
    const range = page.getByRole("slider", {
      name: /compare rejected and accepted/iu,
    });
    await range.focus();
    await range.press("ArrowRight");
    assert.equal(await range.inputValue(), "51");
    assert.equal(
      await range.evaluate((e) =>
        getComputedStyle(e.parentElement).getPropertyValue("--seam").trim(),
      ),
      "51%",
    );
    const rejected = page.locator('[data-state-label="rejected"]');
    const accepted = page.locator('[data-state-label="accepted"]');
    const picture = page.locator(".cinema-picture");
    const checkEnd = async (value) => {
      assert.equal(await range.inputValue(), String(value));
      assert.equal(
        await rejected.isVisible(),
        value === 100,
        "Rejected label at seam endpoint",
      );
      assert.equal(
        await accepted.isVisible(),
        value === 0,
        "Accepted label at seam endpoint",
      );
      assert.match(
        await picture.getAttribute("aria-label"),
        value === 0
          ? /consent accepted.*visible/u
          : /consent rejected.*asleep/u,
      );
    };
    await range.press("Home");
    await checkEnd(0);
    await range.press("End");
    await checkEnd(100);
    const box = await range.boundingBox();
    await page.mouse.click(box.x + 1, box.y + box.height / 2);
    await checkEnd(0);
    await page.mouse.click(box.x + box.width - 1, box.y + box.height / 2);
    await checkEnd(100);
    await page.mouse.click(box.x + box.width * 0.7, box.y + box.height / 2);
    assert.ok(
      Number(await range.inputValue()) > 60,
      "Pointer did not move the seam",
    );
    assert.ok(
      (await rejected.isVisible()) && (await accepted.isVisible()),
      "Both labels must return between the ends",
    );
    assert.match(
      await picture.getAttribute("aria-label"),
      /rejected side.*accepted side/u,
    );
    await page.goto(server.origin);
    await page.getByRole("button", { name: "Change choice" }).waitFor();
    await look.idle(page);
    const returning = await look.stage(page);
    assert.equal(
      Math.round(returning.height),
      Math.round(first.height),
      "Returning stage height changed",
    );
    await page.getByRole("button", { name: "Start over" }).click();
    await look.choice(page, false).waitFor();
    network.files.length = 0;
    await look.choice(page, false).click();
    await page.getByText("You said no. Nothing was loaded.").waitFor();
    await look.idle(page);
    errors.push(...(await look.demo(page, network.files, false, "Reject all")));
    network.report();
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function screenshot(browser, server, engine, width, mode, shots) {
  // WebKit's screenshot helper temporarily injects a stylesheet. Keep it
  // separate from the page that verifies the deployed security policy.
  const viewport = { width, height: width < 600 ? 844 : 960 };
  const options = { viewport, colorScheme: mode, reducedMotion: "reduce" };
  const context = await browser.newContext({
    ...options,
    bypassCSP: engine === "webkit",
  });
  const capture = async (page, state = "", fullPage = true) => {
    // A JavaScript-disabled page does not run animation-frame callbacks.
    if (state !== "no-js") await look.idle(page);
    const suffix = state ? `-${state}` : "";
    await page.screenshot({
      path: join(shots, `site-${engine}-${width}-${mode}${suffix}.png`),
      fullPage,
    });
  };
  try {
    const page = await context.newPage();
    await page.goto(server.origin);
    await look.choice(page, false).waitFor();
    await capture(page);
    if (engine !== "chromium" || ![390, 1440].includes(width)) return;
    if (width === 390) {
      await page.getByRole("button", { name: "Menu", exact: true }).click();
      await page.getByRole("dialog", { name: "Menu" }).waitFor();
      await capture(page, "menu", false);
      await page.keyboard.press("Escape");
    }
    await look.choice(page, true).click();
    await page.getByText("You said yes. All four are awake.").waitFor();
    await capture(page, "accepted");
    await page.getByRole("button", { name: "Start over" }).click();
    await look.choice(page, false).click();
    await page.getByText("You said no. Nothing was loaded.").waitFor();
    await capture(page, "rejected");
    const missing = await page.goto(server.origin + "/unknown/");
    assert.equal(missing.status(), 404);
    await capture(page, "404");
  } finally {
    await context.close();
  }
  const offline = await browser.newContext({
    ...options,
    javaScriptEnabled: false,
  });
  try {
    const page = await offline.newPage();
    await page.goto(server.origin);
    await page.locator("noscript .demo-no-script").waitFor();
    await verifySystemTheme(page, mode);
    await capture(page, "no-js");
  } finally {
    await offline.close();
  }
}

async function extraBrowserChecks(browser, server) {
  const noJs = await browser.newContext({
    javaScriptEnabled: false,
    colorScheme: "dark",
    viewport: { width: 390, height: 844 },
  });
  try {
    const page = await noJs.newPage();
    const seen = [];
    page.on("request", (request) => seen.push(request.url()));
    await page.goto(server.origin);
    await verifySystemTheme(page, "dark");
    const note = page.locator("noscript .demo-no-script");
    await note.waitFor({ timeout: 5000 });
    assert.equal(
      await note.textContent(),
      "Needs JavaScript. Nothing was loaded.",
    );
    for (const heading of await page.getByRole("heading", { level: 2 }).all()) {
      assert.ok(
        await heading.isVisible(),
        "A section is hidden without JavaScript",
      );
    }
    assert.equal(await page.getByRole("slider").count(), 0);
    assert.equal(
      await page
        .locator("[data-comparison]")
        .evaluate((e) => getComputedStyle(e).getPropertyValue("--seam").trim()),
      "50%",
    );
    assert.ok(
      seen.every(
        (url) =>
          new URL(url).origin === server.origin && !url.includes("/demo/"),
      ),
    );
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    assert.ok(
      await page
        .getByRole("dialog", { name: "Menu" })
        .getByRole("link", { name: "Guides" })
        .isVisible(),
    );
    const missing = await page.goto(server.origin + "/unknown/");
    assert.equal(missing.status(), 404);
    assert.ok(
      await page.getByRole("heading", { name: "Page not found." }).isVisible(),
    );
  } finally {
    await noJs.close();
  }

  const context = await browser.newContext({
    colorScheme: "dark",
    permissions: ["clipboard-read", "clipboard-write"],
  });
  try {
    const page = await context.newPage();
    await page.goto(server.origin);
    assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
    const [primary, closing] = await page.locator("[data-command-block]").all();
    const expected = await primary
      .locator("[data-install-command]")
      .textContent();
    for (const block of [primary, closing]) {
      assert.equal(
        await block.locator("[data-install-command]").textContent(),
        expected,
      );
      const copy = block.getByRole("button", { name: "Copy" });
      await copy.focus();
      assert.ok(await look.outline(page), "Copy has no visible keyboard focus");
      await copy.press("Enter");
      await block.getByRole("button", { name: "Copied" }).waitFor();
      assert.equal(
        await block.getByRole("status").textContent(),
        "Install command copied.",
      );
      assert.equal(
        await page.evaluate(() => navigator.clipboard.readText()),
        expected,
      );
    }
    const mode = page.locator("header [data-theme-select]");
    await mode.selectOption("light");
    await page.reload();
    assert.equal(
      await page.locator("html").getAttribute("data-theme"),
      "light",
    );
    assert.equal(await mode.inputValue(), "light");
    await page.setViewportSize({ width: 390, height: 844 });
    const opener = page.getByRole("button", { name: "Menu", exact: true });
    await opener.focus();
    await opener.press("Enter");
    const menu = page.getByRole("dialog", { name: "Menu" });
    await menu.waitFor();
    assert.equal(await menu.getByRole("link").count(), 4);
    await page.keyboard.press("Tab");
    assert.ok(
      await menu.evaluate((panel) => panel.contains(document.activeElement)),
    );
    await page.keyboard.press("Escape");
    assert.ok(
      await opener.evaluate((button) => button === document.activeElement),
    );
  } finally {
    await context.close();
  }
}

async function tabReachesLinks(browser) {
  const page = await browser.newPage();
  try {
    await page.setContent(
      '<a href="/guide">Guide</a><button>Continue</button>',
    );
    await page.keyboard.press("Tab");
    return await page
      .getByRole("link")
      .evaluate((link) => link === document.activeElement);
  } finally {
    await page.close();
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      shots: { type: "string" },
      browser: { type: "string" },
    },
  });
  const [, headers] = await Promise.all([
    validateBuild(defaultDist, join(root, "apps/docs/dist")),
    siteHeaders(defaultDist),
  ]);
  if (values.shots) await mkdir(values.shots, { recursive: true });
  const server = await serve(defaultDist, headers);
  try {
    const engines = Object.entries({ chromium, firefox, webkit });
    if (values.browser)
      assert.ok(engines.some(([name]) => name === values.browser));
    const results = await Promise.allSettled(
      engines
        .filter(([name]) => !values.browser || values.browser === name)
        .map(async ([engine, type]) => {
          const browser = await type.launch();
          try {
            const checkFocus =
              engine !== "webkit" || (await tabReachesLinks(browser));
            if (!checkFocus)
              console.log(
                "WebKit focus walk skipped: Tab does not reach links with the default keyboard setting.",
              );
            for (const width of widths) {
              for (const mode of ["light", "dark"]) {
                try {
                  const checks = [
                    browserPage(
                      browser,
                      server,
                      engine,
                      width,
                      mode,
                      checkFocus,
                    ),
                  ];
                  if (values.shots)
                    checks.push(
                      screenshot(
                        browser,
                        server,
                        engine,
                        width,
                        mode,
                        values.shots,
                      ),
                    );
                  const results = await Promise.allSettled(checks);
                  for (const result of results)
                    if (result.status === "rejected") throw result.reason;
                } catch (error) {
                  throw new Error(
                    `${engine} ${width}px ${mode}: ${error.message}`,
                    { cause: error },
                  );
                }
              }
            }
            if (engine === "chromium")
              await extraBrowserChecks(browser, server);
            console.log(`Site browser check passed in ${engine}.`);
          } finally {
            await browser.close();
          }
        }),
    );
    const failures = results
      .filter((result) => result.status === "rejected")
      .map((result) => result.reason);
    if (failures.length)
      throw new AggregateError(failures, "Site browser checks failed");
  } finally {
    server.close();
  }
}

if (import.meta.main) {
  const started = performance.now();
  await main();
  console.log(
    `Site verification completed in ${((performance.now() - started) / 1000).toFixed(1)} seconds.`,
  );
}
