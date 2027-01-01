import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "@playwright/test";

const command = (version) =>
  `<code data-install-command>npx opencookie@${version} init</code>`;

test("the two totals must refer to the same verify job run", async () => {
  const { validateFacts } = await import("./verify-site.mjs");
  const evidence = {
    count: 10,
    date: "2026-04-14",
    run: "https://github.com/jacksnxly/opencookie/actions/runs/400",
  };
  const facts = {
    version: "1.2.3",
    cliVersion: "1.2.0",
    date: "2026-04-14",
    commit: "a".repeat(40),
    unitTests: evidence,
    browserRuns: { ...evidence, run: evidence.run.replace("/400", "/401") },
  };
  assert.throws(
    () => validateFacts(facts, { version: facts.version, gzipBytes: 1234 }),
    /same GitHub run/u,
  );
});

test("matching stale install commands still fail the release pin", async () => {
  const { verifyInstallCommands } = await import("./site-contracts.mjs");
  const docs = command("0.4.0");
  assert.doesNotThrow(() =>
    verifyInstallCommands(command("0.4.9"), "0.4.9", 1),
  );
  assert.throws(
    () => verifyInstallCommands(docs + docs, "0.4.9", 2),
    /command/u,
  );
  assert.throws(() => verifyInstallCommands(docs, "0.4.9", 1), /command/u);
});

test("CSP on a nonmatching rule cannot protect the homepage", async () => {
  const { parsePagesHeaders, verifyPageHeaders } =
    await import("./site-contracts.mjs");
  const https = "https://opencookie.dev";
  const policy =
    "  Content-Security-Policy: default-src 'none'; script-src 'self'\n";
  assert.throws(
    () =>
      verifyPageHeaders(parsePagesHeaders("/wrong\n" + policy), https + "/"),
    /CSP/u,
  );
  const headers = parsePagesHeaders(
    `/*\n${policy}https://opencookie.dev/fonts/:name.woff\n  ! Content-Security-Policy\n  X-Font: :name\n`,
  );
  assert.doesNotThrow(() => verifyPageHeaders(headers, https + "/"));
  assert.deepEqual(headers(https + "/fonts/site.woff"), { "x-font": "site" });
  assert.equal(
    headers("https://other.example/fonts/site.woff")["x-font"],
    undefined,
  );
});

test("the square tile must actually paint the exact mark", async () => {
  const { verifySquares } = await import("./verify-site.mjs");
  const html =
    '<svg class="test-squares" viewBox="0 0 1000 10" aria-label="5 squares, one per unit test"><defs><pattern id="unit-square" width="10" height="10" patternUnits="userSpaceOnUse"><rect width="7" height="7" fill="currentColor"></rect></pattern></defs><rect width="1000" height="0" fill="url(#unit-square)"></rect><rect y="0" width="50" height="10" fill="url(#unit-square)"></rect></svg>';
  assert.doesNotThrow(() => verifySquares(html, 5));
  assert.throws(
    () => verifySquares(html.replace('fill="currentColor"', 'fill="none"'), 5),
    /square/u,
  );
  assert.throws(
    () =>
      verifySquares(
        html.replace('width="7" height="7"', 'width="6" height="6"'),
        5,
      ),
    /square/u,
  );
});

test("matching HTML cannot validate an invented size when pinned bytes exist", async () => {
  const { verifyDropInRecord } = await import("./site-contracts.mjs");
  const { measureDropIn } = await import("./record-released-cdn.mjs");
  const { sha384Integrity } = await import("./verify-cdn-sri-lib.mjs");
  const bytes = Buffer.from(".oc-root { --oc-paper: #fff; --oc-ink: #000 }");
  const pin = {
    package: "@opencookie-dev/vanilla",
    file: "dist/auto.iife.js",
    version: "1.2.3",
    algorithm: "sha384",
    integrity: sha384Integrity(bytes),
    ...measureDropIn(bytes),
  };
  assert.doesNotThrow(() => verifyDropInRecord(pin, bytes));
  assert.doesNotThrow(() =>
    verifyDropInRecord({ ...pin, gzipBytes: pin.gzipBytes + 1 }),
  );
  assert.throws(
    () => verifyDropInRecord({ ...pin, gzipBytes: pin.gzipBytes + 1 }, bytes),
    /gzip/u,
  );
  assert.throws(
    () => verifyDropInRecord({ ...pin, tokens: ["--oc-ink"] }, bytes),
    /tokens/u,
  );
});

test("Astro frontmatter and browser scripts cannot import package internals", async () => {
  const { astroInternalImports } =
    await import("./verify-site-architecture.mjs");
  const route = "apps/site/src/pages/example.astro";
  assert.deepEqual(
    astroInternalImports(
      route,
      '---\nimport "../../docs/src/site";\n---\n<p>Example</p>',
    ),
    [],
  );
  assert.equal(
    astroInternalImports(
      route,
      '---\nimport "../../../../packages/core/src/domain/probe.ts";\n---',
    )[0],
    "../../../../packages/core/src/domain/probe.ts",
  );
  assert.equal(
    astroInternalImports(
      route,
      '<script>void import("../../../../packages/core/dist/private.js");</script>',
    ).length,
    1,
  );
});

test("robots must explicitly allow the site and name its exact sitemap", async () => {
  const { verifyRobots } = await import("./site-contracts.mjs");
  const expected =
    "User-agent: *\nAllow: /\nSitemap: https://opencookie.dev/sitemap.xml\n";
  assert.doesNotThrow(() => verifyRobots(expected, "https://opencookie.dev"));
  assert.throws(
    () =>
      verifyRobots(
        expected.replace("Allow", "Disallow"),
        "https://opencookie.dev",
      ),
    /robots/u,
  );
});

test("a bundled Astro script src is checked and an inline src is ignored", async () => {
  const { astroInternalImports } =
    await import("./verify-site-architecture.mjs");
  const file = "apps/site/src/pages/index.astro";
  const bundled = "../../../../packages/core/src/domain/probe.ts";
  assert.deepEqual(
    astroInternalImports(file, `<script src='${bundled}'></script>`),
    [bundled],
  );
  assert.deepEqual(
    astroInternalImports(file, `<script src={"${bundled}"}></script>`),
    [bundled],
  );
  assert.deepEqual(
    astroInternalImports(file, `<script src=${bundled}></script>`),
    [bundled],
  );
  assert.deepEqual(
    astroInternalImports(file, `<script is:inline src="${bundled}"></script>`),
    [],
  );
});

test("the keyboard walk reports a visible control removed from Tab order", async () => {
  const { verifyFocusOrder } = await import("./site-browser-contracts.mjs");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <style>:focus-visible { outline: 3px solid #101010; outline-offset: 3px }</style>
      <a href="#main">Skip to content</a>
      <header><a href="/guide">Guide</a></header>
      <main id="main">
        <button>Reject all</button><button>Accept all</button>
        <select aria-label="Colour mode" tabindex="-1"><option>Auto</option></select>
        <input aria-label="Disabled input" disabled>
        <button hidden>Hidden button</button>
        <div inert><a href="/inert">Inert link</a></div>
        <details><summary>More</summary><a href="/closed">Closed link</a></details>
        <div tabindex="0" aria-label="Focusable panel">A panel</div>
      </main>
      <footer><a href="/about">About</a></footer>
    `);
    assert.deepEqual(await verifyFocusOrder(page), [
      "Keyboard walk missed select: Colour mode",
    ]);
    await page
      .getByLabel("Colour mode")
      .evaluate((control) => control.removeAttribute("tabindex"));
    await page.locator("body").focus();
    assert.deepEqual(await verifyFocusOrder(page), []);
  } finally {
    await browser.close();
  }
});
