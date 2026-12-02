import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const read = (file) => readFile(new URL(`../${file}`, import.meta.url), "utf8");

const { packageManager } = JSON.parse(await read("package.json"));
const pnpm = /^pnpm@(\d+\.\d+\.\d+)$/u.exec(packageManager)?.[1];

test("package.json pins one exact pnpm version", () => {
  assert.ok(pnpm, `packageManager is ${packageManager}`);
});

test("every CI job installs the pnpm that package.json pins", async () => {
  const workflow = await read(".github/workflows/ci.yml");
  const setups = workflow.match(/uses: pnpm\/action-setup@/gu) ?? [];
  const versions = [
    ...workflow.matchAll(
      /uses: pnpm\/action-setup@[^\n]*\n {8}with:\n {10}version: (\S+)\n/gu,
    ),
  ].map(([, version]) => version);
  assert.ok(setups.length > 0, "ci.yml installs pnpm with its action");
  assert.equal(versions.length, setups.length, "each setup names a version");
  for (const version of versions) assert.equal(version, pnpm);
});

// Release-proof lines (README, getting started) record the pnpm a release was
// verified with, so they change with the next release candidate, not here.
for (const [file, pattern] of [
  [
    "AGENTS.md",
    /^\| `pnpm install` \| once, with Node\.js \S+ and pnpm (\S+) \|$/mu,
  ],
  [
    "CONTRIBUTING.md",
    /and pnpm `([^`]+)`, the\nversion pinned in `package\.json`/u,
  ],
  [
    "docs/tooling/DOCS-SITE.md",
    /^\| Environment variable `PNPM_VERSION` \| `([^`]+)` \|$/mu,
  ],
]) {
  test(`${file} names the pnpm that package.json pins`, async () => {
    const named = pattern.exec(await read(file))?.[1];
    assert.ok(named, `${file} names a pnpm version`);
    assert.equal(named, pnpm);
  });
}
