import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// Every resolution of a package at or above `from` (any version when it is
// absent) is at least `floor`, the first release that fixes its advisories.
const minimumPatchedVersions = new Map([
  ["cookie", { floor: "0.7.0" }],
  ["fast-uri", { floor: "3.1.9" }],
  ["qs", { floor: "6.16.2" }],
  ["srvx", { floor: "0.11.13" }],
  // GHSA-ghv9-86vm-4v8m
  ["cross-spawn", { from: "7.0.0", floor: "7.1.0" }],
  // GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4; 3.x is outside both.
  ["minimatch", { from: "7.0.0", floor: "11.0.8" }],
  // GHSA-w73w-hhm4-q25p
  ["node-forge", { floor: "1.4.4" }],
  // GHSA-mhqm-9wj8-w7r4, GHSA-7c32-79xj-j3jp and the other tar 7 advisories
  ["tar", { floor: "8.0.2" }],
  // GHSA-6jpm-p5cq-9q44
  ["terser", { from: "5.0.0", floor: "5.51.3" }],
  // GHSA-37g9-w4hg-h9qr
  ["ws", { from: "8.0.0", floor: "8.23.0" }],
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

  for (const [packageName, { from, floor }] of minimumPatchedVersions) {
    const pattern = new RegExp(
      `^  ${escapeRegExp(packageName)}@(\\d+\\.\\d+\\.\\d+):`,
      "gmu",
    );
    const versions = [...packageResolutions.matchAll(pattern)].map(
      (match) => match[1],
    );
    assert.ok(versions.length > 0, `${packageName} must remain audited`);
    for (const version of versions) {
      if (from !== undefined && compareVersions(version, from) < 0) continue;
      if (compareVersions(version, floor) < 0) {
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
