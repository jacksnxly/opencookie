import { once } from "node:events";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { parseArgs } from "node:util";

import { chromium } from "@playwright/test";
import * as check from "./verify-docs-look-lib.mjs";

const routes = {
  start: "/",
  guide: "/getting-started/nuxt/",
  install: "/getting-started/",
  recipe: "/recipes/region-profiles/",
  cli: "/reference/cli/",
  api: "/reference/api/",
  playground: "/playground/",
  missing: "/this-page-does-not-exist/",
};
const widths = [390, 1440, 768, 320, 960, 1280, 1920];
const modes = ["light", "dark"];
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".txt": "text/plain; charset=utf-8",
};

export async function serve(dist) {
  const root = path.resolve(dist);
  const server = createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(
        new URL(req.url, "http://127.0.0.1").pathname,
      );
      const file = path.resolve(root, "." + pathname);
      if (path.relative(root, file).startsWith(".."))
        throw new Error("Outside dist");
      const candidates =
        path.extname(file) && !pathname.endsWith("/")
          ? [file]
          : [path.join(file, "index.html"), file + ".html", file];
      for (const candidate of candidates) {
        const bytes = await readFile(candidate).catch(() => null);
        if (bytes) {
          res.writeHead(200, {
            "content-type":
              types[path.extname(candidate)] ?? "application/octet-stream",
          });
          res.end(bytes);
          return;
        }
      }
    } catch {
      // Malformed paths use the same error page as unknown routes.
    }
    const fallback = await readFile(path.join(root, "404.html")).catch(
      () => null,
    );
    res.writeHead(404, {
      "content-type": types[".html"],
      "x-look-404": fallback ? "present" : "absent",
    });
    res.end(fallback ?? "Missing 404.html");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    origin: "http://127.0.0.1:" + server.address().port,
    close: () => server.close(),
  };
}

function message(error) {
  return error.message.split("\n")[0];
}

export async function auditBuiltRoutes(browser, origin, dist) {
  const files = await readdir(dist, { recursive: true });
  const issues = [];
  let count = 0;
  for (const file of files.sort()) {
    if (!file.endsWith(".html") || ["index.html", "404.html"].includes(file))
      continue;
    count++;
    const html = await readFile(path.join(dist, file), "utf8");
    for (const attribute of ["data-title-panel", "data-column"]) {
      if (!new RegExp(`<[^>]*\\s${attribute}(?:[\\s=>])`, "u").test(html))
        issues.push(`/${file}: missing [${attribute}]`);
    }
  }
  return { issues, count, roundings: 0 };
}

export async function visit(browser, origin, kind, mode, width, shots) {
  const issues = [];
  let roundings = 0;
  const url = origin + routes[kind];
  const start = kind === "start";
  const audit = width === 390 || width === 1440;
  const interactive = start && (audit || width === 768);
  const viewport = { width, height: start && width === 390 ? 844 : 900 };
  async function session(callback) {
    const context = await browser.newContext({
      viewport,
      colorScheme: mode,
      serviceWorkers: "block",
    });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(2000);
      page.setDefaultNavigationTimeout(12000);
      const network = await check.watch(page, mode, origin, issues);
      try {
        const response = await page.goto(url);
        if (
          kind === "missing"
            ? response.status() !== 404 ||
              response.headers()["x-look-404"] !== "present"
            : response.status() !== 200
        ) {
          issues.push(
            "page HTTP " +
              response.status() +
              " expected " +
              (kind === "missing" ? "404.html" : "200") +
              ", " +
              routes[kind],
          );
          return;
        }
        await check.idle(page);
        await callback(page, network.files);
      } finally {
        network.report();
      }
    } finally {
      await context.close();
    }
  }
  async function run(label, fn) {
    try {
      const findings = await fn();
      for (const finding of findings) issues.push(finding + " [" + label + "]");
    } catch (error) {
      issues.push(label + " " + message(error) + ", " + routes[kind]);
    }
  }
  async function inspect(page, label) {
    await check.idle(page);
    await run("boxes " + label, async () => {
      const result = await check.inspectBoxes(page);
      roundings += result.roundings;
      return result.issues;
    });
    if (audit) await run("axe " + label, () => check.axe(page));
  }
  async function reload(page, files, running, label) {
    files.length = 0;
    await page.reload();
    await page.waitForLoadState("networkidle");
    await run("demo " + label, () => check.demo(page, files, running, label));
  }
  async function choose(page, files, accept) {
    const label = accept ? "Accept" : "Reject";
    const before = await check.stage(page);
    if (accept) await check.choice(page, true).click();
    else await run("keyboard Reject", () => check.rejectByKey(page));
    await check.idle(page);
    await page.waitForLoadState("networkidle");
    const compact = width < 960;
    await run("jump " + label, () => check.jump(page, before, compact));
    await run("decision " + label, () =>
      check.decisionCopy(
        page,
        accept
          ? "You said yes. All four are awake."
          : "You said no. Nothing was loaded.",
      ),
    );
    await run("demo " + label, () => check.demo(page, files, accept, label));
    if (accept && audit) await inspect(page, "accepted");
    const answered = await check.stage(page);
    let early;
    if (width === 390) {
      await page.route(
        /\/_astro\/index\.astro_astro_type_script[^/]*\.js$/u,
        async (route) => {
          try {
            // Measure the server layout while the runtime module is still held back.
            await page
              .locator(".start-section")
              .first()
              .waitFor({ state: "attached" });
            await check.idle(page);
            early = await check.stage(page);
          } finally {
            await route.continue();
          }
        },
        { times: 1 },
      );
    }
    await reload(page, files, accept, label + " reload");
    if (width === 390)
      await run("returning visitor", () =>
        check.returningStage(page, answered, early),
      );
    if (accept) {
      await run("demo withdraw", () => check.settings(page, null, true));
      await reload(page, files, false, "withdraw reload");
    }
  }
  try {
    await session(async (page, files) => {
      if ((await page.locator("html").getAttribute("data-theme")) !== mode)
        issues.push("theme expected " + mode + ", html");
      if (start || kind === "guide") {
        await page.waitForLoadState("networkidle");
        const cls = await page.evaluate(() => globalThis.lookCLS);
        if (!(cls < 0.02)) issues.push("jump CLS " + cls + ", html");
      }
      if (shots && [390, 768, 1440].includes(width))
        await page.screenshot({
          path: path.join(shots, `${kind}-${mode}-${width}.png`),
        });
      await inspect(page, "initial");
      if (width === 1440 && (kind === "guide" || kind === "playground"))
        await run("column", () => check.column(page));
      if (audit && kind === "playground")
        await run("playground guide styling", () =>
          check.playgroundGuide(page),
        );
      if (width === 1440) await run("type", () => check.type(page));
      if (start && (interactive || width === 320))
        await run("buttons", () => check.buttons(page));
      if (interactive) {
        await run("demo load", () =>
          check.demo(page, files, false, "before choice"),
        );
      }
      if (audit && start) {
        const opened = async (label) => {
          await inspect(page, label);
          if (label === "settings")
            await run("settings copy", () => check.settingsCopy(page));
        };
        const search = page.locator("[data-search-button]:visible").first();
        if (await search.isVisible()) {
          await run("keyboard search button", () =>
            check.search(page, null, opened),
          );
          await search.focus();
          await run("keyboard search shortcut", () => check.search(page, true));
        } else issues.push("keyboard missing search, [data-search-button]");
        if (width === 390)
          await run("keyboard menu", () => check.menu(page, opened));
        await run("keyboard settings", () => check.settings(page, opened));
      }
      if (interactive) {
        if (await check.choice(page, true).isVisible()) {
          await choose(page, files, true);
        } else issues.push("demo missing choice, Accept all");
      }
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.reload();
      await check.idle(page);
      await run("motion", () => check.motion(page, false));
    });
    if (interactive)
      await session(async (page) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.reload();
        await page.waitForLoadState("networkidle");
        if (!(await check.choice(page, true).isVisible())) return;
        await check.choice(page, true).click();
        await check.idle(page);
        await page.waitForLoadState("networkidle");
        await run("motion film", () => check.motion(page, true));
      });
    if (interactive)
      await session(async (page, files) => {
        await page.waitForLoadState("networkidle");
        if (!(await check.choice(page, false).isVisible())) {
          issues.push("keyboard missing choice, Reject all");
          return;
        }
        await run("keyboard Tab", () => check.tabOrder(page));
        await choose(page, files, false);
      });
    if (start && width === 390)
      await session(async (page, files) => {
        const before = await check.stage(page);
        await page.locator('[data-oc-action="dismiss"]').press("Enter");
        await check.idle(page);
        await run("dismissed stage", () => check.jump(page, before, true));
        await run("dismissed copy", () =>
          check.decisionCopy(page, "No answer yet. Everything stays asleep."),
        );
        if (
          !(await page
            .getByRole("button", { name: "Choose", exact: true })
            .isVisible())
        )
          issues.push("dismissed choice cannot be reopened with Choose");
        await page.evaluate(() =>
          localStorage.setItem(
            "opencookie.start-page",
            JSON.stringify({ schemaVersion: 999, record: {} }),
          ),
        );
        await reload(page, files, false, "invalid answer reload");
        if (!(await check.choice(page, true).isVisible()))
          issues.push("invalid stored choice did not reopen the window");
      });
  } catch (error) {
    issues.push("page " + message(error) + ", " + routes[kind]);
  }
  return { issues: [...new Set(issues)], roundings };
}

export async function runLook({
  dist,
  only,
  shots,
  browser: sharedBrowser,
  log = console.log,
  error = console.error,
}) {
  let passed = true;
  const reportError = (finding) => {
    error("LOOK ERROR: " + finding);
    passed = false;
  };
  const kinds =
    only === undefined ? Object.keys(routes) : [...new Set(only.split(","))];
  for (const kind of kinds)
    if (!Object.hasOwn(routes, kind)) throw new Error("Unknown kind " + kind);
  if (shots) await mkdir(shots, { recursive: true });
  const server = await serve(dist);
  const browser = sharedBrowser ?? (await chromium.launch());
  try {
    let roundings = 0;
    if (only === undefined || kinds.includes("playground")) {
      const audit = await auditBuiltRoutes(browser, server.origin, dist);
      audit.issues.forEach(reportError);
      roundings += audit.roundings;
      log(`LOOK guide layout: ${audit.count} built content routes`);
    }
    const jobs = kinds.flatMap((kind) =>
      modes.flatMap((mode) => widths.map((width) => ({ kind, mode, width }))),
    );
    async function worker() {
      while (jobs.length) {
        const { kind, mode, width } = jobs.shift();
        const report = (issue) => {
          reportError(
            `${kind} ${mode} ${width}: ${issue.replaceAll(/\s+/gu, " ")}`,
          );
        };
        try {
          const result = await visit(
            browser,
            server.origin,
            kind,
            mode,
            width,
            shots,
          );
          roundings += result.roundings;
          result.issues.forEach(report);
        } catch (error) {
          report("page " + message(error) + ", " + routes[kind]);
        }
      }
    }
    await Promise.all(Array.from({ length: 4 }, worker));
    if (!roundings) {
      reportError(`${kinds[0]} light 390: zero roundings across run, html`);
    }
    log(
      `LOOK ${only === undefined ? "full" : "partial"}: ${kinds.length} page kinds, ${modes.length} modes, ${widths.length} widths, ${roundings} roundings`,
    );
    return passed;
  } finally {
    server.close();
    if (!sharedBrowser) await browser.close();
  }
}

async function main() {
  const {
    values: { dist, only, shots },
  } = parseArgs({
    options: {
      dist: {
        type: "string",
        default: path.resolve(import.meta.dirname, "../apps/docs/dist"),
      },
      only: { type: "string" },
      shots: { type: "string" },
    },
  });
  if (!(await runLook({ dist, only, shots }))) process.exitCode = 1;
}

if (import.meta.main)
  await main().catch((error) => {
    console.error(
      "LOOK ERROR: start light 390: " + message(error) + ", command",
    );
    process.exitCode = 1;
  });
