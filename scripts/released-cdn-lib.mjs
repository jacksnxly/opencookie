// The docs pin the last published drop-in. Every other canonical source pins
// the drop-in this repository builds, which can run ahead of that release.
import {
  canonicalCdnUrl,
  validateCdnIntegrityMetadata,
} from "./verify-cdn-sri-lib.mjs";

export const RELEASED_CDN_PATH = "apps/docs/released-cdn.json";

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
