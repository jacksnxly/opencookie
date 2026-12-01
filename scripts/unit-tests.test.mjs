import assert from "node:assert/strict";
import test from "node:test";

import { planBuilds } from "./unit-tests.mjs";

const OLD = 100;
const NEW = 200;

function pkg(
  name,
  dir,
  dependencies,
  { build = OLD, source = OLD, extraSources = [] } = {},
) {
  return {
    name,
    dir,
    dependencies,
    exports: [
      { file: `${dir}/dist/index.js`, mtime: build },
      { file: `${dir}/dist/index.cjs`, mtime: build },
    ],
    sourceFiles: [
      { file: `${dir}/src/index.ts`, mtime: source },
      ...extraSources.map((extra) => ({
        file: `${dir}/src/${extra.name}`,
        mtime: extra.mtime,
      })),
    ],
  };
}

function workspace(overrides = {}) {
  const make = (name, dir, dependencies) =>
    pkg(name, dir, dependencies, overrides[name]);
  return [
    make("@opencookie-dev/core", "packages/core", []),
    make("@opencookie-dev/vanilla", "packages/adapters/vanilla", [
      "@opencookie-dev/core",
    ]),
    make("@opencookie-dev/react", "packages/adapters/react", [
      "@opencookie-dev/core",
    ]),
    make("@opencookie-dev/vue", "packages/adapters/vue", [
      "@opencookie-dev/core",
    ]),
    make("@opencookie-dev/next", "packages/adapters/next", [
      "@opencookie-dev/react",
    ]),
    make("@opencookie-dev/nuxt", "packages/adapters/nuxt", [
      "@opencookie-dev/core",
      "@opencookie-dev/vue",
    ]),
    make("opencookie", "packages/cli", [
      "@opencookie-dev/core",
      "@opencookie-dev/vanilla",
    ]),
  ];
}

const CORE = "@opencookie-dev/core";
const VANILLA = "@opencookie-dev/vanilla";
const REACT = "@opencookie-dev/react";
const VUE = "@opencookie-dev/vue";

test("1. no positional argument needs core, vanilla, react and vue", () => {
  const plan = planBuilds([], workspace());
  assert.deepEqual(new Set(plan.needed), new Set([CORE, VANILLA, REACT, VUE]));
  assert.ok(plan.needed.indexOf(CORE) < plan.needed.indexOf(VANILLA));
  assert.deepEqual(plan.stale, []);
});

test("2. a core test needs nothing, even when core source is newer", () => {
  const plan = planBuilds(
    ["packages/core/src/x.test.ts"],
    workspace({ [CORE]: { source: NEW } }),
  );
  assert.deepEqual(plan.needed, []);
  assert.deepEqual(plan.stale, []);
});

test("3. a vanilla test needs core and builds it only when stale", () => {
  const arg = ["packages/adapters/vanilla/src/y.test.ts"];
  const fresh = planBuilds(arg, workspace());
  assert.deepEqual(fresh.needed, [CORE]);
  assert.deepEqual(fresh.stale, []);

  const newer = planBuilds(arg, workspace({ [CORE]: { source: NEW } }));
  assert.deepEqual(newer.stale, [CORE]);

  const missing = workspace();
  missing[0].exports[1].mtime = null;
  assert.deepEqual(planBuilds(arg, missing).stale, [CORE]);
});

test("4. a cli test needs core and vanilla and builds only the stale ones", () => {
  const arg = ["packages/cli/src/z.test.ts"];
  const fresh = planBuilds(arg, workspace());
  assert.deepEqual(fresh.needed, [CORE, VANILLA]);
  assert.deepEqual(fresh.stale, []);

  const coreSourceNewer = planBuilds(
    arg,
    workspace({
      [CORE]: { source: 150, build: 160 },
      [VANILLA]: { build: 120 },
    }),
  );
  assert.deepEqual(coreSourceNewer.stale, [VANILLA]);

  const both = planBuilds(
    arg,
    workspace({ [CORE]: { source: NEW }, [VANILLA]: { build: 120 } }),
  );
  assert.deepEqual(both.stale, [CORE, VANILLA]);
});

test("5. a next test needs react and core, dependencies first", () => {
  const plan = planBuilds(
    ["packages/adapters/next/src/a.test.ts"],
    workspace({ [CORE]: { source: NEW }, [REACT]: { build: 120 } }),
  );
  assert.deepEqual(plan.needed, [CORE, REACT]);
  assert.deepEqual(plan.stale, [CORE, REACT]);
});

test("6. a bare filter, alone or mixed with a package path, needs all four", () => {
  for (const args of [
    ["change-event"],
    ["packages/core/src/x.test.ts", "change-event"],
  ]) {
    const plan = planBuilds(args, workspace());
    assert.deepEqual(
      new Set(plan.needed),
      new Set([CORE, VANILLA, REACT, VUE]),
    );
  }
});

test("7. flags are not paths", () => {
  const plan = planBuilds(
    ["--reporter=dot", "packages/core/src/x.test.ts"],
    workspace({ [CORE]: { source: NEW } }),
  );
  assert.deepEqual(plan.needed, []);
  assert.deepEqual(plan.stale, []);
});

test("8. a newer test file does not make a build stale", () => {
  const tests = [
    { name: "a.test.ts", mtime: NEW },
    { name: "deep/b.test.tsx", mtime: NEW },
  ];
  const arg = ["packages/adapters/vanilla/src/y.test.ts"];
  const plan = planBuilds(arg, workspace({ [CORE]: { extraSources: tests } }));
  assert.deepEqual(plan.stale, []);

  const real = planBuilds(
    arg,
    workspace({
      [CORE]: { extraSources: [{ name: "c.ts", mtime: NEW }, ...tests] },
    }),
  );
  assert.deepEqual(real.stale, [CORE]);
});
