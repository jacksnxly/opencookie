import { describe, expect, it } from "vitest";

import config from "./tsdown.config.js";

interface BuildConfig {
  readonly format?: unknown;
  readonly minify?: unknown;
  readonly outputOptions?: { readonly comments?: unknown };
}

const buildConfigs = config as unknown as readonly BuildConfig[];

// The drop-in reaches browsers as built, so nothing after the build reads its
// annotation comments such as `/* @__PURE__ */`, which rolldown keeps in
// minified output since 1.2.9.
describe("the drop-in build", () => {
  it("leaves annotation comments out of the minified drop-in", () => {
    const dropIn = buildConfigs.find(({ format }) => format === "iife");

    expect(dropIn?.minify).toBe(true);
    expect(dropIn?.outputOptions?.comments).toMatchObject({
      annotation: false,
    });
  });
});
