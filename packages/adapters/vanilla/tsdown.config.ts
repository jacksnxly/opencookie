import { defineConfig } from "tsdown";

export default defineConfig([
  {
    entry: ["src/index.ts"],
    format: ["esm", "cjs"],
    platform: "browser",
    target: "es2022",
    dts: true,
    sourcemap: true,
    clean: true,
    fixedExtension: false,
    hash: false,
  },
  {
    entry: ["src/auto.ts"],
    format: "iife",
    platform: "browser",
    target: "es2022",
    dts: false,
    sourcemap: true,
    clean: false,
    fixedExtension: false,
    hash: false,
    minify: true,
    // Browsers run the drop-in as built, so the annotation comments rolldown
    // keeps in minified output since 1.2.9 would only add bytes.
    outputOptions: {
      comments: { annotation: false, jsdoc: false, legal: true },
    },
    // V8 explicit compile hint: compile eagerly off the main thread while the
    // script streams, instead of lazily on the main thread at first call.
    // Measured to remove the first-visit long task.
    banner: { js: "//# allFunctionsCalledOnLoad" },
    deps: {
      alwaysBundle: [/^@opencookie-dev\/core(?:\/|$)/u],
    },
  },
]);
