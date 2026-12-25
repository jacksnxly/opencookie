// The docs pin the last published drop-in. Every other canonical source pins
// the drop-in this repository builds, which can run ahead of that release.
import {
  canonicalCdnUrl,
  validateCdnIntegrityMetadata,
} from "./verify-cdn-sri-lib.mjs";

export const RELEASED_CDN_PATH = "apps/docs/released-cdn.json";

/** The checksums `init` compares an existing loader with. */
export const PUBLISHED_LOADERS_PATH = "packages/cli/src/published-loaders.ts";

/** Docs samples that show the last published release, one script each. */
export const RELEASED_CDN_SOURCES = Object.freeze([
  Object.freeze({
    expectedCount: 1,
    path: "apps/docs/samples/cdn-one-line.sample.ts",
  }),
  Object.freeze({
    expectedCount: 1,
    path: "apps/docs/samples/subdomain-cdn.sample.ts",
  }),
]);

/** Canonical sources that stay pinned to the drop-in this repository builds. */
export const BUILD_CDN_SOURCES = Object.freeze([
  Object.freeze({
    expectedCount: 3,
    path: "packages/adapters/vanilla/README.md",
  }),
  Object.freeze({ expectedCount: 1, path: "fixtures/plain-cdn/index.html" }),
  Object.freeze({ expectedCount: 1, path: "packages/cli/src/init.ts" }),
]);

/**
 * Replaces every canonical CDN URL and integrity of `previous` with those of
 * `next`. Refuses a sample that does not still carry the previous release.
 *
 * @param {string} source
 * @param {object} previous
 * @param {object} next
 * @returns {string}
 */
export function rebindReleasedSnippet(source, previous, next) {
  if (typeof source !== "string") {
    throw new TypeError("A released CDN sample must be text.");
  }
  const from = validateCdnIntegrityMetadata(previous);
  const to = validateCdnIntegrityMetadata(next);
  const previousUrl = canonicalCdnUrl(from);
  const nextUrl = canonicalCdnUrl(to);
  if (!source.includes(previousUrl)) {
    throw new Error(
      "The sample does not contain the previous release's CDN URL.",
    );
  }
  if (!source.includes(from.integrity)) {
    throw new Error(
      "The sample does not contain the previous release's integrity.",
    );
  }
  return source
    .replaceAll(previousUrl, nextUrl)
    .replaceAll(from.integrity, to.integrity);
}

/**
 * Adds a release's checksum at the end of the CLI's list. A release that is
 * already listed stays as it is, and another checksum for it is refused.
 *
 * @param {string} source
 * @param {object} metadata
 * @returns {string}
 */
export function addPublishedLoader(source, metadata) {
  const { integrity, version } = validateCdnIntegrityMetadata(metadata);
  const listed = [
    ...source.matchAll(/^ {2}"([\d.]+)":\s+"(sha384-[A-Za-z\d+/]{64})",$/gmu),
  ].find((entry) => entry[1] === version);
  if (listed !== undefined) {
    if (listed[2] === integrity) return source;
    throw new Error(
      `The list already has another integrity for ${version}: ${listed[2]}.`,
    );
  }
  if (!source.endsWith("\n};\n")) {
    throw new Error("The list of published loaders does not end as expected.");
  }
  return `${source.slice(0, -"};\n".length)}  "${version}":\n    "${integrity}",\n};\n`;
}
