// Between releases, main's CDN snippets carry the integrity of a drop-in the
// CDN does not serve at the pinned version yet. The vanilla README says so
// above them, and the release that pins the new version drops the line again,
// because that README ships to npm.

/** The line the vanilla README carries while main runs ahead of the latest release. */
export const AHEAD_OF_RELEASE_LINE =
  "On `main`, this README is ahead of the latest release: its snippets carry the integrity of a drop-in that is not published yet, so browsers refuse to run them from the CDN. Copy the snippets from [the package page on npm](https://www.npmjs.com/package/@opencookie-dev/vanilla), which shows the README of the latest release.";

const CDN_HEADING = "## One-line CDN setup\n\n";
// Any line that opens like the warning, so an edited copy is removed as well.
const AHEAD_LINE_PATTERN =
  /^On `main`, this README is ahead of the latest release[^\n]*\n\n?/mu;

/**
 * The vanilla README after a rebind. The version step (`versionMoved`) pins
 * the release being cut, so the line goes. A re-pin at the same version with
 * new bytes (`integrityChanged`) pins a drop-in the CDN does not serve at that
 * version, so the line is there once, under the CDN heading. Anything else
 * leaves the README as it is.
 *
 * @param {string} readme
 * @param {{ versionMoved: boolean, integrityChanged: boolean }} change
 * @returns {string}
 */
export function withAheadOfReleaseLine(
  readme,
  { versionMoved, integrityChanged },
) {
  const present = AHEAD_LINE_PATTERN.test(readme);
  if (versionMoved) {
    return present ? readme.replace(AHEAD_LINE_PATTERN, "") : readme;
  }
  if (!integrityChanged || present) return readme;
  if (!readme.includes(CDN_HEADING)) {
    throw new Error(
      "The vanilla README has no '## One-line CDN setup' heading to put the ahead-of-release line under.",
    );
  }
  return readme.replace(
    CDN_HEADING,
    () => `${CDN_HEADING}${AHEAD_OF_RELEASE_LINE}\n\n`,
  );
}
