import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import {
  AHEAD_OF_RELEASE_LINE,
  withAheadOfReleaseLine,
} from "./rebind-cdn-sri-lib.mjs";

const HEADING = "## One-line CDN setup";
const released = [
  "# @opencookie-dev/vanilla",
  "",
  "The no-framework browser adapter.",
  "",
  HEADING,
  "",
  "The auto IIFE contains the core client.",
  "",
].join("\n");
const ahead = released.replace(
  `${HEADING}\n\n`,
  `${HEADING}\n\n${AHEAD_OF_RELEASE_LINE}\n\n`,
);

test("a re-pin at the released version adds the line under the CDN heading", () => {
  assert.equal(
    withAheadOfReleaseLine(released, {
      versionMoved: false,
      integrityChanged: true,
    }),
    ahead,
  );
});

test("another re-pin at that version keeps exactly one line", () => {
  assert.equal(
    withAheadOfReleaseLine(ahead, {
      versionMoved: false,
      integrityChanged: true,
    }),
    ahead,
  );
});

test("the version step removes the line, whether or not the bytes moved", () => {
  for (const integrityChanged of [true, false]) {
    assert.equal(
      withAheadOfReleaseLine(ahead, { versionMoved: true, integrityChanged }),
      released,
    );
    assert.equal(
      withAheadOfReleaseLine(released, {
        versionMoved: true,
        integrityChanged,
      }),
      released,
    );
  }
});

test("the version step removes an edited line too, so it never ships to npm", () => {
  const edited = released.replace(
    `${HEADING}\n\n`,
    `${HEADING}\n\nOn \`main\`, this README is ahead of the latest release, reworded.\n\n`,
  );
  assert.equal(
    withAheadOfReleaseLine(edited, {
      versionMoved: true,
      integrityChanged: true,
    }),
    released,
  );
});

test("a rebind that moves neither the version nor the bytes leaves the README alone", () => {
  for (const readme of [released, ahead]) {
    assert.equal(
      withAheadOfReleaseLine(readme, {
        versionMoved: false,
        integrityChanged: false,
      }),
      readme,
    );
  }
});

test("a README without the CDN heading is refused, not left without the line", () => {
  assert.throws(
    () =>
      withAheadOfReleaseLine("# @opencookie-dev/vanilla\n", {
        versionMoved: false,
        integrityChanged: true,
      }),
    /One-line CDN setup/u,
  );
});

test("the line sends readers to the README of the latest release on npm", () => {
  assert.match(
    AHEAD_OF_RELEASE_LINE,
    /^On `main`, this README is ahead of the latest release: /u,
  );
  assert.match(
    AHEAD_OF_RELEASE_LINE,
    /\(https:\/\/www\.npmjs\.com\/package\/@opencookie-dev\/vanilla\)/u,
  );
});

test("the vanilla README has the heading the line goes under", async () => {
  const readme = await readFile(
    new URL("../packages/adapters/vanilla/README.md", import.meta.url),
    "utf8",
  );
  assert.ok(readme.includes(`\n${HEADING}\n\n`));
});
