import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { planBuilds, readWorkspace } from "./unit-tests.mjs";

const vanillaTest = ["packages/adapters/vanilla/src/x.test.ts"];

// Plans a vanilla test's builds over a workspace written to disk: core, and
// vanilla, which depends on it. Every source is from second 100 and every
// build from second 200, until `change` moves a file.
function planAfter(change = () => {}) {
  const root = mkdtempSync(path.join(tmpdir(), "unit-tests-workspace-"));
  const write = (file, content, second) => {
    const full = path.join(root, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
    utimesSync(full, second, second);
  };
  try {
    write(
      "packages/core/package.json",
      JSON.stringify({
        exports: {
          ".": { import: "./dist/index.js", types: "./dist/index.d.ts" },
          "./package.json": "./package.json",
          "./templates/*": "./templates/*",
        },
        name: "@x/core",
      }),
      100,
    );
    write(
      "packages/adapters/vanilla/package.json",
      JSON.stringify({
        dependencies: { "@x/core": "workspace:^" },
        exports: { ".": "./dist/index.js" },
        name: "@x/vanilla",
      }),
      100,
    );
    write("packages/core/src/index.ts", "", 100);
    write("packages/core/src/index.test.ts", "", 100);
    write("packages/core/dist/index.js", "", 200);
    write("packages/core/dist/index.d.ts", "", 200);
    write("packages/adapters/vanilla/src/index.ts", "", 100);
    write("packages/adapters/vanilla/dist/index.js", "", 200);
    change({ root, write });
    return planBuilds(vanillaTest, readWorkspace(root));
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}

describe("pnpm test reading the workspace from disk", () => {
  it("needs core for a vanilla test and builds nothing while core's build is newer than its source", () => {
    assert.deepEqual(planAfter(), { needed: ["@x/core"], stale: [] });
  });

  it("builds core once a core source file is newer than its build", () => {
    const plan = planAfter(({ write }) =>
      write("packages/core/src/index.ts", "changed", 300),
    );
    assert.deepEqual(plan.stale, ["@x/core"]);
  });

  it("builds core when a file its exports name is missing", () => {
    const plan = planAfter(({ root }) =>
      rmSync(path.join(root, "packages/core/dist/index.js")),
    );
    assert.deepEqual(plan.stale, ["@x/core"]);
  });

  it("does not count a newer core test file as a changed source", () => {
    const plan = planAfter(({ write }) =>
      write("packages/core/src/index.test.ts", "changed", 300),
    );
    assert.deepEqual(plan.stale, []);
  });

  it("dates a build by its JavaScript, not by its type declarations", () => {
    const plan = planAfter(({ write }) =>
      write("packages/core/dist/index.d.ts", "", 50),
    );
    assert.deepEqual(plan.stale, []);
  });
});
