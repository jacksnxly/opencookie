import assert from "node:assert/strict";
import { test } from "node:test";

const run = "https://github.com/jacksnxly/opencookie/actions/runs/52963430030";
const facts = {
  version: "0.7.3",
  date: "2026-12-31",
  commit: "127261c489b33a46bc172946b6fe77c94fbac49f",
  unitTests: { count: 5197, run, date: "2026-12-31" },
  browserRuns: { count: 362, run, date: "2026-12-31" },
};
const released = { version: "0.7.3", gzipBytes: 45358 };

test("release facts reject a stale release or malformed evidence", async () => {
  const { validateFacts } = await import("./verify-site.mjs");
  assert.doesNotThrow(() => validateFacts(facts, released));
  assert.throws(
    () => validateFacts(facts, { ...released, version: "0.7.4" }),
    /version/u,
  );
  assert.throws(
    () =>
      validateFacts(
        {
          ...facts,
          unitTests: { ...facts.unitTests, run: "https://github.com/" },
        },
        released,
      ),
    /run/u,
  );
});

test("square evidence rejects a missing square and a malformed tile", async () => {
  const { verifySquares } = await import("./verify-site.mjs");
  const field =
    '<svg viewBox="0 0 30 20" aria-label="5 squares, one per unit test"><defs><pattern id="unit-square" width="10" height="10" patternUnits="userSpaceOnUse"><rect width="7" height="7" fill="currentColor"></rect></pattern></defs><rect width="30" height="10" fill="url(#unit-square)"></rect><rect y="10" width="20" height="10" fill="url(#unit-square)"></rect></svg>';
  assert.doesNotThrow(() => verifySquares(field, 5));
  assert.throws(
    () =>
      verifySquares(field.replace('y="10" width="20"', 'y="10" width="10"'), 5),
    /square/u,
  );
  assert.throws(
    () => verifySquares(field.replace('width="7"', 'width="11"'), 5),
    /square/u,
  );
});

test("foreign URLs are allowed for navigation, never as dependencies", async () => {
  const { verifyHosts } = await import("./verify-site.mjs");
  assert.doesNotThrow(() =>
    verifyHosts(
      "index.html",
      '<a href="https://docs.opencookie.dev/">Guides</a>',
    ),
  );
  for (const [file, text] of [
    ["index.html", '<iframe src="//outside.example/map"></iframe>'],
    [
      "index.html",
      '<a href="/guide" ping="https://outside.example/track">Guide</a>',
    ],
    ["site.css", "body{background:url(https://outside.example/paper)}"],
    ["site.js", 'fetch("https://outside.example/data")'],
  ])
    assert.throws(() => verifyHosts(file, text), /Foreign host/u);
});

test("preview metadata rejects the wrong image dimensions", async () => {
  const { verifyPreview } = await import("./verify-site.mjs");
  const png = Buffer.from(
    "89504e470d0a1a0a0000000d49484452000004b000000276",
    "hex",
  );
  assert.doesNotThrow(() => verifyPreview(png));
  png.writeUInt32BE(1201, 16);
  assert.throws(() => verifyPreview(png), /width/u);
});

test("the built release block cannot silently change a published count", async () => {
  const { verifyNumbers } = await import("./verify-site.mjs");
  const { Window } = await import("happy-dom");
  const { document } = new Window();
  document.body.innerHTML = `
    <a data-fact="version">0.7.3</a>
    <time data-fact="release-date" datetime="2026-12-31">31 December 2026</time>
    <a href="${run}"><strong data-fact="unit-tests">5,197</strong><time data-fact="unit-date" datetime="2026-12-31">31 December 2026</time></a>
    <a href="${run}"><strong data-fact="browser-runs">362</strong><time data-fact="browser-date" datetime="2026-12-31">31 December 2026</time></a>
    <a href="https://github.com/jacksnxly/opencookie/blob/${facts.commit}/scripts/architecture.test.mjs#L462"><strong data-fact="requests">0</strong></a>
    <strong data-fact="gzip-rounded">45 KB</strong>
    <span data-fact="gzip-bytes">45,358 bytes</span>
    <strong data-fact="gzip-kb">45.4 KB</strong>
    <span data-fact="host-kb">19.7 KB</span><span data-fact="geist-kb">23.4 KB</span>
    <span data-fact="fonts-total">19.672 + 23.364 = 43.036 KB</span>
    <a href="https://github.com/jacksnxly/opencookie/blob/main/LICENSE"><strong data-fact="licence">MIT</strong></a>
  `;
  const sources = { host: 19672, geist: 23364, licence: "MIT" };
  assert.doesNotThrow(() => verifyNumbers(document, facts, released, sources));
  document.querySelector('[data-fact="unit-tests"]').textContent = "5,215";
  assert.throws(
    () => verifyNumbers(document, facts, released, sources),
    /unit-tests/u,
  );
});

test("docs links fail for missing routes and missing fragments", async () => {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { verifyDocsLinks } = await import("./verify-site.mjs");
  const dist = await mkdtemp(join(import.meta.dirname, ".site-links-"));
  try {
    await writeFile(join(dist, "index.html"), '<h2 id="install">Install</h2>');
    await verifyDocsLinks(["https://docs.opencookie.dev/#install"], dist);
    await assert.rejects(
      verifyDocsLinks(["https://docs.opencookie.dev/#missing"], dist),
      /fragment/u,
    );
    await assert.rejects(
      verifyDocsLinks(["https://docs.opencookie.dev/missing/"], dist),
      /Missing docs link/u,
    );
  } finally {
    await rm(dist, { recursive: true, force: true });
  }
});
