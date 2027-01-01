// Records the last published drop-in as the snippet the docs show.
// The integrity argument is the hash from the release record. It has to equal
// the SHA-384 of the file jsDelivr serves for that exact version. This script
// never copies a hash from the CDN into the docs on its own.
//
// Usage: node scripts/record-released-cdn.mjs <version> --integrity sha384-…
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";

import {
  PUBLISHED_LOADERS_PATH,
  RELEASED_CDN_PATH,
  RELEASED_CDN_SOURCES,
  addPublishedLoader,
  rebindReleasedSnippet,
} from "./released-cdn-lib.mjs";
import {
  canonicalCdnUrl,
  sha384Integrity,
  validateCdnIntegrityMetadata,
} from "./verify-cdn-sri-lib.mjs";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));

function parseArgs(argv) {
  if (
    argv.length !== 3 ||
    argv[1] !== "--integrity" ||
    argv[0].startsWith("-") ||
    argv[2].length === 0
  ) {
    throw new Error(
      "Usage: node scripts/record-released-cdn.mjs <version> --integrity sha384-…",
    );
  }
  return { integrity: argv[2], version: argv[0] };
}

function read(relative) {
  return readFile(path.join(repositoryRoot, relative), "utf8");
}

export function measureDropIn(bytes) {
  return {
    gzipBytes: gzipSync(bytes, { level: 9 }).length,
    tokens: [
      ...new Set(bytes.toString("utf8").match(/--oc-[a-z]+(?:-[a-z]+)*/gu)),
    ].sort(),
  };
}

async function recordReleasedCdn(argv) {
  const { integrity, version } = parseArgs(argv);
  const next = validateCdnIntegrityMetadata({
    algorithm: "sha384",
    file: "dist/auto.iife.js",
    integrity,
    package: "@opencookie-dev/vanilla",
    version,
  });
  const url = canonicalCdnUrl(next);
  let response;
  try {
    response = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not download ${url}. ${reason} Nothing was written.`,
      { cause: error },
    );
  }
  if (!response.ok) {
    throw new Error(
      `jsDelivr returned ${String(response.status)} for ${url}. Nothing was written.`,
    );
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength === 0) {
    throw new Error(
      `jsDelivr returned an empty file for ${url}. Nothing was written.`,
    );
  }
  const served = sha384Integrity(bytes);
  if (served !== next.integrity) {
    throw new Error(
      `Refusing to write. The recorded integrity does not match the SHA-384 of ${url}. Recorded ${next.integrity}. Served ${served}. The integrity has to come from the release record. Nothing was written.`,
    );
  }

  let previousText;
  try {
    previousText = await read(RELEASED_CDN_PATH);
  } catch (error) {
    if (error instanceof Error && error.code === "ENOENT") {
      throw new Error(
        `${RELEASED_CDN_PATH} is missing, so there is no previous release pin to replace. Nothing was written.`,
        { cause: error },
      );
    }
    throw error;
  }
  const previous = validateCdnIntegrityMetadata(JSON.parse(previousText));
  // Every new text before the first write, so a sample that lacks the
  // previous pin leaves the tree untouched.
  const updates = [];
  for (const [relative, update] of [
    ...RELEASED_CDN_SOURCES.map((source) => [
      source.path,
      (text) => rebindReleasedSnippet(text, previous, next),
    ]),
    [PUBLISHED_LOADERS_PATH, (text) => addPublishedLoader(text, next)],
  ]) {
    try {
      updates.push([relative, update(await read(relative))]);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`${relative}: ${reason} Nothing was written.`, {
        cause: error,
      });
    }
  }
  const releasedText = `${JSON.stringify({ ...next, ...measureDropIn(bytes) }, null, 2)}\n`;
  for (const [relative, text] of updates) {
    await writeFile(path.join(repositoryRoot, relative), text);
  }
  await writeFile(path.join(repositoryRoot, RELEASED_CDN_PATH), releasedText);
  console.log(
    `Recorded ${next.package}@${next.version} ${next.file} ${next.integrity}.`,
  );
  console.log(
    `Updated ${[RELEASED_CDN_PATH, ...updates.map(([relative]) => relative)].join(", ")}.`,
  );
}

if (import.meta.main) {
  try {
    await recordReleasedCdn(process.argv.slice(2));
  } catch (error) {
    console.error(
      `[record-released-cdn] ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}
