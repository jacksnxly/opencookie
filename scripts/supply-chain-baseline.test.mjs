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
  ["qs", [{ floor: "6.16.2" }]],
  ["srvx", [{ floor: "0.11.13" }]],
  // GHSA-ghv9-86vm-4v8m
  ["cross-spawn", [{ floor: "6.0.7" }, { from: "7.0.0", floor: "7.1.0" }]],
  // GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4; 3.x is outside both.
  ["minimatch", [{ from: "7.0.0", floor: "11.0.8" }]],
  // GHSA-w73w-hhm4-q25p
  ["node-forge", [{ floor: "1.4.4" }]],
  // GHSA-rfgr-cjwv-66j6
  [
    "semver",
    [
      { floor: "5.7.3" },
      { from: "6.0.0", floor: "6.3.2" },
      { from: "7.0.0", floor: "7.8.6" },
    ],
  ],
  // GHSA-mhqm-9wj8-w7r4, GHSA-7c32-79xj-j3jp and the other tar 7 advisories
  ["tar", [{ floor: "8.0.2" }]],
  // GHSA-6jpm-p5cq-9q44
  ["terser", [{ floor: "4.8.2" }, { from: "5.0.0", floor: "5.51.3" }]],
  // GHSA-37g9-w4hg-h9qr
  [
    "ws",
    [
      { floor: "5.2.8" },
      { from: "6.0.0", floor: "6.2.7" },
      { from: "7.0.0", floor: "7.5.14" },
      { from: "8.0.0", floor: "8.23.0" },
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
  assert.equal(missedFloor("ws", "5.2.7"), "5.2.8");
  assert.equal(missedFloor("ws", "6.2.6"), "6.2.7");
  assert.equal(missedFloor("ws", "7.5.13"), "7.5.14");
  assert.equal(missedFloor("ws", "7.5.14"), undefined);
  assert.equal(missedFloor("ws", "8.22.9"), "8.23.0");
  assert.equal(missedFloor("terser", "4.8.1"), "4.8.2");
  assert.equal(missedFloor("terser", "5.51.2"), "5.51.3");
  assert.equal(missedFloor("cross-spawn", "6.0.6"), "6.0.7");
  assert.equal(missedFloor("cross-spawn", "7.0.6"), "7.1.0");
  assert.equal(missedFloor("minimatch", "10.2.3"), "11.0.8");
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
