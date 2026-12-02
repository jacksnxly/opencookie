import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const config = await readFile(
  new URL("../.github/dependabot.yml", import.meta.url),
  "utf8",
);

// The npm entry's groups, in file order, each with the values of its keys.
function npmGroups(text) {
  const lines = text.split("\n");
  const start = lines.findIndex((line) =>
    /^ {2}- package-ecosystem: npm$/u.test(line),
  );
  assert.notEqual(start, -1, "dependabot.yml has an npm entry");
  const groups = [];
  let inGroups = false;
  for (const line of lines.slice(start + 1)) {
    if (/^ {2}- /u.test(line)) break;
    if (/^ {4}groups:$/u.test(line)) {
      inGroups = true;
      continue;
    }
    if (!inGroups) continue;
    if (/^ {4}\S/u.test(line)) break;
    const name = /^ {6}([\w-]+):$/u.exec(line);
    if (name) {
      groups.push({ name: name[1], keys: {} });
      continue;
    }
    const key = /^ {8}([\w-]+): (.+)$/u.exec(line);
    if (key && groups.length > 0) groups.at(-1).keys[key[1]] = key[2];
  }
  return groups;
}

const groups = npmGroups(config);

test("development minors and patches keep arriving as one group", () => {
  const development = groups.find((group) => group.name === "development");
  assert.deepEqual(development?.keys, {
    "dependency-type": "development",
    "update-types": "[minor, patch]",
  });
});

for (const [name, patterns] of [
  ["vitest", '["vitest", "@vitest/*"]'],
  ["stryker", '["@stryker-mutator/*"]'],
]) {
  test(`the ${name} packages, pinned to each other, take a major in one pull request`, () => {
    const group = groups.find((candidate) => candidate.name === name);
    assert.deepEqual(group?.keys, { patterns, "update-types": "[major]" });
    assert.ok(
      groups.indexOf(group) > groups.findIndex((g) => g.name === "development"),
      `${name} comes after development, so its minors and patches stay in development`,
    );
  });
}
