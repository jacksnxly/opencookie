// What a visitor's choice does in each kind of region when the browser gets in
// the way, checked with the banner's own buttons in three browsers.
//
//   node scripts/verify-region-grid.mjs                    the built workspace
//   node scripts/verify-region-grid.mjs --tarballs <dir>   packed packages
//
// Regions: opt-in, opt-out, and none given. Situations: storage full, storage
// blocked, a private window, two tabs, a no after a yes, a yes after a no.
/* global window */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { chromium, firefox, webkit } from "@playwright/test";

const run = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const KEY = "opencookie.consent";
const NOT_SAVED = "We could not save your choice";
const REGIONS = {
  "opt-in": { region: "DE", listed: true, runsUnasked: false },
  "opt-out": { region: "US-CA", listed: true, runsUnasked: true },
  none: { listed: false, runsUnasked: false },
};

async function distributions() {
  const flag = process.argv.indexOf("--tarballs");
  if (flag === -1) {
    return {
      core: path.join(root, "packages/core/dist"),
      vanilla: path.join(root, "packages/adapters/vanilla/dist"),
      source: "the built workspace",
      dispose: () => Promise.resolve(),
    };
  }
  const folder = path.resolve(process.argv[flag + 1] ?? "");
  const files = await readdir(folder);
  const work = await mkdtemp(path.join(os.tmpdir(), "opencookie-grid-"));
  const unpack = async (name) => {
    const found = files.filter((file) =>
      new RegExp(`^opencookie-dev-${name}-\\d.*\\.tgz$`, "u").test(file),
    );
    if (found.length !== 1) {
      throw new Error(`${folder} must hold one packed ${name} package.`);
    }
    const target = path.join(work, name);
    await mkdir(target);
    await run("tar", ["-xzf", path.join(folder, found[0]), "-C", target]);
    return { dist: path.join(target, "package/dist"), file: found[0] };
  };
  const core = await unpack("core");
  const vanilla = await unpack("vanilla");
  return {
    core: core.dist,
    vanilla: vanilla.dist,
    source: `${core.file} and ${vanilla.file}`,
    dispose: () => rm(work, { force: true, recursive: true }),
  };
}

function markup(setup, name) {
  const { listed, region } = REGIONS[name];
  const optional =
    '<script type="text/plain" data-oc-resource="analytics-script" data-oc-category="analytics" data-src="./analytics.js"></script>';
  const profile = listed
    ? `data-oc-opt-out-regions="US" data-oc-region="${region}"`
    : "";
  const imports = {
    "@opencookie-dev/core": "/core/index.js",
    ...Object.fromEntries(
      ["application", "auto", "domain", "infrastructure", "reconciliation"].map(
        (entry) => [`@opencookie-dev/core/${entry}`, `/core/${entry}.js`],
      ),
    ),
    "@opencookie-dev/vanilla": "/vanilla/index.js",
  };
  const start =
    setup === "drop-in"
      ? `<script defer data-oc-policy-version="1" data-oc-storage-key="${KEY}" data-oc-purpose-id="analytics" data-oc-purpose-label="Analytics" data-oc-purpose-description="Counts visits." data-oc-gpc-purpose-id="analytics" ${profile} src="/vanilla/auto.iife.js"></script>`
      : `<script type="importmap">${JSON.stringify({ imports })}</script>
<script type="module">
import { bootstrapOpenCookie } from "@opencookie-dev/vanilla";
bootstrapOpenCookie({
  globalPrivacyControl: { purposeIds: ["analytics"] },
  policyDefinition: {
    dataCategories: [{ id: "usage" }], operations: [{ id: "measure" }], providers: [{ id: "site" }],
    purposes: [{ dataCategoryIds: ["usage"], disclosure: "Counts visits.", id: "analytics", operationIds: ["measure"], providerIds: ["site"], recipientIds: ["site"], retentionIds: ["year"] }],
    recipients: [{ id: "site" }], retentions: [{ id: "year" }],
  },
  policyVersion: "1",
  ${listed ? `regionProfile: { optOutPurposeIds: ["analytics"], optOutRegions: ["US"], region: "${region}" },` : ""}
  storageKey: "${KEY}",
});
</script>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shop</title>${optional}${start}</head><body><h1>Shop</h1><a href="#settings" data-oc-open-preferences>Cookie settings</a></body></html>`;
}

async function serve({ core, vanilla }) {
  const server = http.createServer(async (request, response) => {
    const { pathname } = new URL(request.url, "http://localhost");
    const [, first, second, third] = pathname.split("/");
    // A page whose storage is blocked has no origin of its own.
    response.setHeader("access-control-allow-origin", "*");
    try {
      if (first === "core" || first === "vanilla") {
        const folder = first === "core" ? core : vanilla;
        const body = await readFile(path.join(folder, path.basename(second)));
        response.setHeader("content-type", "text/javascript");
        response.end(body);
      } else if (third === "analytics.js") {
        response.setHeader("content-type", "text/javascript");
        response.end("window.analyticsRuns = true;");
      } else if (third === "blocked") {
        response.setHeader("content-type", "text/html");
        response.end(
          `<!doctype html><title>Frame</title><iframe sandbox="allow-scripts" src="./" style="width:100%;height:90vh"></iframe>`,
        );
      } else if (third === "") {
        response.setHeader("content-type", "text/html");
        response.end(markup(first, second));
      } else {
        throw new Error("unknown path");
      }
    } catch {
      response.statusCode = 404;
      response.end();
    }
  });
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    close: () => server.close(),
    origin: `http://127.0.0.1:${String(server.address().port)}`,
  };
}

/** One tab with the banner's own controls. */
async function tab(context, address, { blocked = false } = {}) {
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  let frame;
  // A page that stops a script already running reloads itself, so everything
  // here waits for the banner and tries again when the page went away.
  const settle = async () => {
    await page.waitForTimeout(300);
    await frame.waitForSelector("[data-oc-root]", { state: "attached" });
  };
  const steadily = async (work) => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await work();
      } catch (error) {
        if (attempt === 6) throw error;
        await settle();
      }
    }
  };
  const load = async () => {
    await page.goto(blocked ? `${address}blocked` : address);
    frame = blocked
      ? await (await page.waitForSelector("iframe")).contentFrame()
      : page.mainFrame();
    await frame.waitForSelector("[data-oc-root]", { state: "attached" });
    await settle();
  };
  const control = (action) =>
    frame.locator(`[data-oc-action="${action}"]`).first();
  // The bar has a button for each answer. After a choice, and under a listed
  // region's default, the settings have the switches and their own buttons.
  const answer = async (yes) => {
    const direct = control(yes ? "accept-all" : "reject-all");
    if (await direct.isVisible()) {
      await direct.click({ timeout: 1_500 });
    } else {
      await frame
        .locator("a[data-oc-open-preferences]")
        .click({ timeout: 1_500 });
      await control("save").waitFor({ timeout: 1_500 });
      if (!yes && (await direct.isVisible())) {
        await direct.click({ timeout: 1_500 });
      } else if (!yes && (await control("withdraw").isVisible())) {
        await control("withdraw").click({ timeout: 1_500 });
      } else {
        const choice = frame.locator(
          '[data-oc-root] input[type="checkbox"]:enabled',
        );
        for (const input of await choice.all()) {
          if ((await input.isChecked()) !== yes) await input.press("Space");
        }
        await control("save").click({ timeout: 1_500 });
      }
    }
    await settle();
  };
  await load();
  return {
    evaluate: (work) => steadily(() => frame.evaluate(work)),
    load,
    no: () => steadily(() => answer(false)),
    runs: () =>
      steadily(() => frame.evaluate(() => window.analyticsRuns === true)),
    stored: () =>
      steadily(() =>
        frame.evaluate((key) => window.localStorage.getItem(key), KEY),
      ),
    told: () => frame.getByText(NOT_SAVED).first().isVisible(),
    yes: () => steadily(() => answer(true)),
  };
}

/** Fills the storage to its last character, as another script on the site can. */
const fillUp = (_context, page) =>
  page.evaluate(() => {
    let size = 4_000_000;
    let filled = "";
    while (size >= 1) {
      try {
        window.localStorage.setItem("filler", filled + "x".repeat(size));
        filled += "x".repeat(size);
      } catch {
        size = Math.floor(size / 2);
      }
    }
  });
const refuseWrites = async (context, page) => {
  await context.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException(
        "The quota has been exceeded.",
        "QuotaExceededError",
      );
    };
  });
  await page.load();
};

function situations(name, address) {
  const { runsUnasked } = REGIONS[name];
  const expect = (actual, expected, what) => {
    if (actual !== expected) {
      throw new Error(`${what}: ${String(actual)}, not ${String(expected)}`);
    }
  };
  // Under a listed region's default a first yes changes nothing and is not
  // stored, so there the visitor says no before.
  const storeYes = async (page) => {
    if (runsUnasked) {
      await page.no();
      await page.load();
    }
    await page.yes();
    expect(
      /"analytics":"granted"/u.test((await page.stored()) ?? ""),
      true,
      "the yes is stored",
    );
    expect(await page.runs(), true, "after the yes");
    await page.load();
    expect(await page.runs(), true, "next page after the yes");
  };
  const full = async (browser, exhaust, writable) => {
    const fresh = async (choose) => {
      const context = await browser.newContext();
      const page = await tab(context, address);
      if (choose === "yes") await storeYes(page);
      if (choose === "no") {
        await page.no();
        await page.load();
      }
      await exhaust(context, page);
      return { context, page };
    };
    {
      const { context, page } = await fresh();
      await page.yes();
      // Under a listed region's default these switches change nothing, so
      // there is nothing to save.
      expect(await page.told(), !runsUnasked, "a first yes: told");
      if (!runsUnasked) {
        expect(await page.runs(), false, "a first yes that was not saved runs");
      }
      await page.load();
      expect(await page.runs(), runsUnasked, "next page after an unsaved yes");
      await context.close();
    }
    {
      const { context, page } = await fresh();
      await page.no();
      expect(await page.told(), true, "a first no: told it was not saved");
      expect(await page.stored(), null, "a first no that was not saved");
      await context.close();
    }
    {
      const { context, page } = await fresh("no");
      await page.no();
      await page.load();
      expect(await page.runs(), false, "next page after a second no");
      expect((await page.stored()) === null, false, "the stored no is gone");
      await context.close();
    }
    {
      const { context, page } = await fresh("no");
      await page.yes();
      const stored = await page.stored();
      expect(stored === null, false, "the stored no is gone after a yes");
      const granted = /"analytics":"granted"/u.test(stored);
      await page.load();
      // The filler leaves no room for the longer yes, so the no stays.
      expect(granted, false, "a yes over a stored no was saved");
      expect(await page.runs(), false, "next page after an unsaved yes");
      await context.close();
    }
    {
      const { context, page } = await fresh("yes");
      // A page confirms a stored yes with a write before anything runs.
      expect(await page.runs(), writable, "a stored yes");
      await page.no();
      const stored = await page.stored();
      expect(
        /"analytics":"granted"/u.test(stored ?? ""),
        false,
        "a yes is still stored after the no",
      );
      await page.load();
      // Without room for the no nothing is stored, and a listed region reads
      // its default again.
      expect(
        await page.runs(),
        stored === null && runsUnasked,
        "next page after a no over a stored yes",
      );
      await context.close();
    }
  };
  return {
    "a no after a yes": async (browser) => {
      const context = await browser.newContext();
      const page = await tab(context, address);
      expect(await page.runs(), runsUnasked, "first page");
      await storeYes(page);
      await page.no();
      expect(await page.told(), false, "told it was not saved");
      await page.load();
      expect(await page.runs(), false, "next page after the no");
      const other = await tab(context, address);
      expect(await other.runs(), false, "a new tab after the no");
      await context.close();
    },
    "a yes after a no": async (browser) => {
      const context = await browser.newContext();
      const page = await tab(context, address);
      await page.no();
      await page.load();
      expect(await page.runs(), false, "next page after the no");
      await page.yes();
      expect(await page.runs(), true, "after the yes");
      await page.load();
      expect(await page.runs(), true, "next page after the yes");
      await context.close();
    },
    "a private window": async (browser) => {
      const usual = await browser.newContext();
      const page = await tab(usual, address);
      await page.yes();
      const hidden = await browser.newContext();
      const secret = await tab(hidden, address);
      expect(await secret.runs(), runsUnasked, "a private window's first page");
      await secret.no();
      await secret.load();
      expect(await secret.runs(), false, "a private window after its no");
      await page.load();
      expect(await page.runs(), true, "the usual window keeps its yes");
      await hidden.close();
      const next = await browser.newContext();
      const again = await tab(next, address);
      expect(await again.runs(), runsUnasked, "the next private window");
      await Promise.all([usual.close(), next.close()]);
    },
    "storage blocked": async (browser) => {
      const context = await browser.newContext();
      for (const choice of ["yes", "no"]) {
        const page = await tab(context, address, { blocked: true });
        const blocked = await page.evaluate(() => {
          try {
            return window.localStorage === null;
          } catch {
            return true;
          }
        });
        expect(blocked, true, "the storage is blocked");
        expect(await page.runs(), false, "a page that cannot read its storage");
        await page[choice]();
        expect(await page.runs(), false, `after a ${choice} it cannot save`);
        await page.load();
        expect(await page.runs(), false, `next page after the ${choice}`);
      }
      await context.close();
    },
    "storage full": async (browser) => {
      await full(browser, fillUp, true);
      await full(browser, refuseWrites, false);
    },
    "two tabs at once": async (browser) => {
      const context = await browser.newContext();
      const [one, two] = [
        await tab(context, address),
        await tab(context, address),
      ];
      // A tab that stays open follows the other one, without a new page load.
      const follows = async (page, expected, what) => {
        const end = Date.now() + 10_000;
        while ((await page.runs()) !== expected && Date.now() < end) {
          await new Promise((done) => setTimeout(done, 100));
        }
        expect(await page.runs(), expected, what);
      };
      await one.yes();
      expect(await one.runs(), true, "the first tab after its yes");
      await two.no();
      await follows(one, false, "the open first tab after the other's no");
      await Promise.all([one.load(), two.load()]);
      expect(await one.runs(), false, "the first tab after the other's no");
      expect(await two.runs(), false, "the second tab after its no");
      for (let round = 0; round < 3; round += 1) {
        await Promise.all([one.yes(), two.no()]);
        await one.evaluate(() => new Promise((done) => setTimeout(done, 500)));
        const granted = /"analytics":"granted"/u.test(await one.stored());
        await follows(one, granted, "the open first tab follows the store");
        await follows(two, granted, "the open second tab follows the store");
        await Promise.all([one.load(), two.load()]);
        expect(await one.runs(), granted, "the first tab follows the store");
        expect(await two.runs(), granted, "the second tab follows the store");
      }
      await Promise.all([one.no(), two.no()]);
      await Promise.all([one.load(), two.load()]);
      expect(await one.runs(), false, "the first tab after both said no");
      expect(await two.runs(), false, "the second tab after both said no");
      await context.close();
    },
  };
}

const packages = await distributions();
const site = await serve(packages);
let failures = 0;
let checks = 0;
try {
  console.log(`Regions and situations on ${packages.source}`);
  await Promise.all(
    [chromium, firefox, webkit].map(async (type) => {
      const browser = await type.launch();
      try {
        for (const setup of ["drop-in", "modules"]) {
          for (const name of Object.keys(REGIONS)) {
            const cells = situations(name, `${site.origin}/${setup}/${name}/`);
            for (const [situation, check] of Object.entries(cells)) {
              checks += 1;
              const line = `${type.name().padEnd(8)} ${setup.padEnd(7)} ${name.padEnd(7)} ${situation}`;
              try {
                await check(browser);
                console.log(`ok    ${line}`);
              } catch (error) {
                failures += 1;
                console.log(`FAIL  ${line}: ${error.message.split("\n")[0]}`);
              }
            }
          }
        }
      } finally {
        await browser.close();
      }
    }),
  );
} finally {
  site.close();
  await packages.dispose();
}
console.log(`${String(checks - failures)} of ${String(checks)} passed`);
process.exitCode = failures === 0 && checks === 108 ? 0 : 1;
