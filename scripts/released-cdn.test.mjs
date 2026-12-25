import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  BUILD_CDN_SOURCES,
  PUBLISHED_LOADERS_PATH,
  RELEASED_CDN_PATH,
  RELEASED_CDN_SOURCES,
  addPublishedLoader,
  rebindReleasedSnippet,
} from "./released-cdn-lib.mjs";
import {
  assertCdnScriptMarkup,
  canonicalCdnUrl,
  validateCdnIntegrityMetadata,
} from "./verify-cdn-sri-lib.mjs";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const read = (relative) =>
  readFile(path.join(repositoryRoot, relative), "utf8");

const release = (version, character) => ({
  algorithm: "sha384",
  file: "dist/auto.iife.js",
  integrity: `sha384-${character.repeat(64)}`,
  package: "@opencookie-dev/vanilla",
  version,
});
const older = release("1.2.3", "A");
const newer = release("1.3.0", "B");
const snippet = (metadata) =>
  `<script defer src="${canonicalCdnUrl(metadata)}" integrity="${metadata.integrity}" crossorigin="anonymous"></script>`;

test("the docs samples carry the version and integrity of the last release", async () => {
  const released = validateCdnIntegrityMetadata(
    JSON.parse(await read(RELEASED_CDN_PATH)),
  );
  assert.deepEqual(
    RELEASED_CDN_SOURCES.map((source) => source.path),
    [
      "apps/docs/samples/cdn-one-line.sample.ts",
      "apps/docs/samples/subdomain-cdn.sample.ts",
    ],
  );
  for (const source of RELEASED_CDN_SOURCES) {
    assertCdnScriptMarkup(await read(source.path), released, {
      expectedCount: source.expectedCount,
      label: source.path,
    });
  }
});

test("the sources pinned to main's build are all outside the docs", () => {
  assert.deepEqual(
    BUILD_CDN_SOURCES.map((source) => [source.path, source.expectedCount]),
    [
      ["packages/adapters/vanilla/README.md", 3],
      ["fixtures/plain-cdn/index.html", 1],
      ["packages/cli/src/init.ts", 1],
    ],
  );
});

test("a re-pin to main's build names no file of the docs", async () => {
  assert.doesNotMatch(await read("scripts/rebind-cdn-sri.mjs"), /apps\/docs/u);
});

test("a new release replaces every URL and integrity of the previous one", () => {
  const source = `${snippet(older)}\nintegrity: "${older.integrity}",\n`;
  assert.equal(
    rebindReleasedSnippet(source, older, newer),
    `${snippet(newer)}\nintegrity: "${newer.integrity}",\n`,
  );
});

test("a sample without the previous release's URL or integrity is refused", () => {
  assert.throws(() => rebindReleasedSnippet(snippet(newer), older, newer));
  assert.throws(() =>
    rebindReleasedSnippet(
      snippet(older).replace(older.integrity, newer.integrity),
      older,
      newer,
    ),
  );
  assert.throws(() =>
    rebindReleasedSnippet(
      snippet(older).replace("@1.2.3/", "@1.2.2/"),
      older,
      newer,
    ),
  );
});

test("a release record without an exact version or a SHA-384 token is refused", () => {
  assert.throws(() =>
    rebindReleasedSnippet(snippet(older), older, {
      ...newer,
      version: "latest",
    }),
  );
  assert.throws(() =>
    rebindReleasedSnippet(snippet(older), older, {
      ...newer,
      integrity: "sha384-short",
    }),
  );
});

test("the CLI's list has the last release, and adding it again changes nothing", async () => {
  const list = await read(PUBLISHED_LOADERS_PATH);
  const released = JSON.parse(await read(RELEASED_CDN_PATH));
  assert.ok(list.includes(`"${released.version}":`));
  assert.equal(addPublishedLoader(list, released), list);
});

test("a new release is added at the end of the CLI's list", async () => {
  const list = await read(PUBLISHED_LOADERS_PATH);
  const next = release("99.0.0", "B");
  const added = addPublishedLoader(list, next);
  assert.equal(
    added,
    list.replace(/\};\n$/u, `  "99.0.0":\n    "${next.integrity}",\n};\n`),
  );
  assert.equal(addPublishedLoader(added, next), added);
});

test("another checksum for a listed release is refused", async () => {
  const list = await read(PUBLISHED_LOADERS_PATH);
  assert.throws(
    () => addPublishedLoader(list, release("0.7.0", "B")),
    /another integrity for 0\.7\.0/u,
  );
  assert.throws(() => addPublishedLoader("", release("0.7.0", "B")));
});
