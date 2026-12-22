import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

import { build } from "tsdown";

import { consumerBundleOutputOptions } from "./verify-core-consumer-sizes-lib.mjs";

/**
 * One minified browser ESM bundle of an entry, with every OpenCookie package
 * inlined from the build its alias names. The live size gate and the published
 * baseline both use it, so their numbers compare.
 */
export async function bundleConsumerEntry({
  alias,
  entryPath,
  name,
  repositoryRoot,
  temporaryDirectory,
}) {
  const safeName = name.replaceAll(/[^a-z0-9]+/gu, "-");
  const outputDirectory = path.join(temporaryDirectory, safeName, "dist");
  await build({
    alias,
    clean: true,
    config: false,
    cwd: repositoryRoot,
    deps: { alwaysBundle: [/^@opencookie-dev\//u] },
    dts: false,
    entry: { graph: entryPath },
    fixedExtension: false,
    format: "esm",
    hash: false,
    logLevel: "silent",
    minify: true,
    outDir: outputDirectory,
    outputOptions: structuredClone(consumerBundleOutputOptions),
    platform: "browser",
    sourcemap: false,
    target: "es2022",
  });
  const fileNames = await readdir(outputDirectory);
  const javaScriptFile = fileNames.find((fileName) => fileName.endsWith(".js"));
  return {
    code:
      javaScriptFile === undefined
        ? ""
        : await readFile(path.join(outputDirectory, javaScriptFile), "utf8"),
    fileNames,
  };
}
