import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// Each package lists, for every release line its advisories affect, the first
// release that fixes them. A resolution is held to the floor of the last line
// whose `from` it reaches (a line without `from` starts at 0.0.0), so the lines
// ascend; a resolution below every `from` is outside the advisories.
const minimumPatchedVersions = new Map([
  ["cookie", [{ floor: "0.7.0" }]],
  ["fast-uri", [{ floor: "3.1.9" }]],
  // GHSA-c239-qjhw-c3qg, GHSA-w4g8-mp59-hhc3, GHSA-ph72-6qx5-m2gq
  ["glob", [{ from: "9.2.0", floor: "15.0.20" }]],
  // GHSA-2xrw-5p2q-h55j
  [
    "js-yaml",
    [
      { from: "3.0.0", floor: "3.15.3" },
      { from: "4.0.0", floor: "4.3.3" },
    ],
  ],
  ["qs", [{ floor: "6.16.2" }]],
  ["srvx", [{ floor: "0.11.13" }]],
  // GHSA-ghv9-86vm-4v8m
  ["cross-spawn", [{ floor: "6.0.7" }, { from: "7.0.0", floor: "7.1.0" }]],
  // GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4, GHSA-j45f-28x4-x885; 3.x is outside
  // them.
  ["minimatch", [{ from: "7.0.0", floor: "11.0.31" }]],
  // GHSA-77vm-jqgc-x9wh and the node-forge advisories before it
  ["node-forge", [{ floor: "1.7.0" }]],
  // GHSA-rfgr-cjwv-66j6
  [
    "semver",
    [
      { floor: "5.7.3" },
      { from: "6.0.0", floor: "6.3.2" },
      { from: "7.0.0", floor: "7.8.6" },
    ],
  ],
  // GHSA-h4px-73qx-fmc4 and the tar advisories before it
  ["tar", [{ floor: "8.2.2" }]],
  // GHSA-6jpm-p5cq-9q44
  ["terser", [{ floor: "4.8.2" }, { from: "5.0.0", floor: "5.51.3" }]],
  // GHSA-8862-65x6-997w, GHSA-25qv-j4h4-x525
  [
    "ws",
    [
      { floor: "5.2.10" },
      { from: "6.0.0", floor: "6.2.9" },
      { from: "7.0.0", floor: "7.5.16" },
      { from: "8.0.0", floor: "8.23.4" },
    ],
  ],
]);

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function compareVersions(left, right) {
  const leftParts = left.split(".").map(Number);
  const rightParts = right.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    const difference = leftParts[index] - rightParts[index];
    if (difference !== 0) return difference;
  }
  return 0;
}

// The floor a resolution falls short of, or undefined when it meets its line's
// floor or lies outside every line.
function missedFloor(packageName, version) {
  const line = minimumPatchedVersions
    .get(packageName)
    .findLast(
      ({ from }) => from === undefined || compareVersions(version, from) >= 0,
    );
  return line !== undefined && compareVersions(version, line.floor) < 0
    ? line.floor
    : undefined;
}

test("each advisory line of a package holds its own patched floor", () => {
  for (const [packageName, lines] of minimumPatchedVersions) {
    const starts = lines.map(({ from }) => from ?? "0.0.0");
    assert.deepEqual(
      starts,
      [...starts].sort(compareVersions),
      `${packageName}'s advisory lines must ascend`,
    );
  }
  assert.equal(missedFloor("ws", "5.2.9"), "5.2.10");
  assert.equal(missedFloor("ws", "6.2.8"), "6.2.9");
  assert.equal(missedFloor("ws", "7.5.15"), "7.5.16");
  assert.equal(missedFloor("ws", "7.5.16"), undefined);
  assert.equal(missedFloor("ws", "8.23.3"), "8.23.4");
  assert.equal(missedFloor("js-yaml", "3.14.1"), "3.15.3");
  assert.equal(missedFloor("js-yaml", "4.3.2"), "4.3.3");
  assert.equal(missedFloor("js-yaml", "5.6.1"), undefined);
  assert.equal(missedFloor("terser", "4.8.1"), "4.8.2");
  assert.equal(missedFloor("terser", "5.51.2"), "5.51.3");
  assert.equal(missedFloor("cross-spawn", "6.0.6"), "6.0.7");
  assert.equal(missedFloor("cross-spawn", "7.0.6"), "7.1.0");
  assert.equal(missedFloor("minimatch", "10.2.3"), "11.0.31");
  // minimatch 3 is outside both of its advisories.
  assert.equal(missedFloor("minimatch", "3.1.2"), undefined);
});

test("the lockfile excludes the audited vulnerable transitive versions", async () => {
  const lockfile = await readFile(
    new URL("../pnpm-lock.yaml", import.meta.url),
    "utf8",
  );
  const packagesStart = lockfile.indexOf("\npackages:\n");
  const snapshotsStart = lockfile.indexOf("\nsnapshots:\n");
  assert.ok(packagesStart >= 0, "lockfile packages section must exist");
  assert.ok(
    snapshotsStart > packagesStart,
    "lockfile snapshots must follow packages",
  );
  const packageResolutions = lockfile.slice(packagesStart, snapshotsStart);
  const violations = [];

  for (const packageName of minimumPatchedVersions.keys()) {
    const pattern = new RegExp(
      `^  ${escapeRegExp(packageName)}@(\\d+\\.\\d+\\.\\d+):`,
      "gmu",
    );
    const versions = [...packageResolutions.matchAll(pattern)].map(
      (match) => match[1],
    );
    assert.ok(versions.length > 0, `${packageName} must remain audited`);
    for (const version of versions) {
      const floor = missedFloor(packageName, version);
      if (floor !== undefined) {
        violations.push(
          `${packageName}@${version} is below patched version ${floor}`,
        );
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    "lockfile contains package resolutions below their audited patched floors",
  );
});
