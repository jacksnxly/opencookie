// Measures the published drop-in and programmatic route from the npm tarballs
// and compares them with RELEASED_SIZES, the baseline every budget line reports
// growth against. Run it once the release is live; it exits 1 and prints the
// measured values when the baseline is not that release's.
//
// Usage: node scripts/verify-released-sizes.mjs <vanilla version> <core version>
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";

import { bundleConsumerEntry } from "./consumer-bundle.mjs";
import {
  RELEASED_SIZES,
  verifyProgrammaticRouteGraphs,
} from "./verify-core-consumer-sizes-lib.mjs";

const run = promisify(execFile);
const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const versionPattern = /^\d+\.\d+\.\d+$/u;

async function unpackPublished(name, version, directory) {
  const url = `https://registry.npmjs.org/@opencookie-dev/${name}/-/${name}-${version}.tgz`;
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) {
    throw new Error(`npm returned ${String(response.status)} for ${url}.`);
  }
  const target = path.join(directory, name);
  await mkdir(target, { recursive: true });
  const tarball = path.join(directory, `${name}.tgz`);
  await writeFile(tarball, Buffer.from(await response.arrayBuffer()));
  await run("tar", ["-xzf", tarball, "-C", target, "--strip-components=1"]);
  return target;
}

async function importAliases(name, packageRoot) {
  const manifest = JSON.parse(
    await readFile(path.join(packageRoot, "package.json"), "utf8"),
  );
  // Longest specifier first: a bare package alias would swallow its subpaths.
  return Object.entries(manifest.exports)
    .filter(([, target]) => typeof target?.import?.default === "string")
    .map(([subpath, target]) => [
      `@opencookie-dev/${name}${subpath.slice(1)}`,
      path.join(packageRoot, target.import.default),
    ])
    .sort(([left], [right]) => right.length - left.length);
}

async function measurePublished(vanillaVersion, coreVersion, directory) {
  const [vanillaRoot, coreRoot] = await Promise.all([
    unpackPublished("vanilla", vanillaVersion, directory),
    unpackPublished("core", coreVersion, directory),
  ]);
  const dropIn = await readFile(path.join(vanillaRoot, "dist/auto.iife.js"));
  const alias = Object.fromEntries([
    ...(await importAliases("core", coreRoot)),
    ...(await importAliases("vanilla", vanillaRoot)),
  ]);
  const [route] = await verifyProgrammaticRouteGraphs({
    bundle: ({ graph }) =>
      bundleConsumerEntry({
        alias,
        entryPath: path.join(repositoryRoot, graph.entry),
        name: graph.name,
        repositoryRoot,
        temporaryDirectory: directory,
      }),
  });
  return {
    "vanilla auto IIFE": gzipSync(dropIn, { level: 9 }).byteLength,
    "vanilla auto IIFE raw": dropIn.byteLength,
    "vanilla programmatic route": route.gzipBytes,
    "vanilla programmatic route raw": route.rawBytes,
  };
}

const [vanillaVersion = "", coreVersion = "", ...rest] = process.argv.slice(2);
if (
  !versionPattern.test(vanillaVersion) ||
  !versionPattern.test(coreVersion) ||
  rest.length > 0
) {
  console.error(
    "Usage: node scripts/verify-released-sizes.mjs <vanilla version> <core version>",
  );
  process.exit(1);
}

await mkdir(path.join(repositoryRoot, ".cache"), { recursive: true });
const directory = await mkdtemp(
  path.join(repositoryRoot, ".cache/released-sizes-"),
);
try {
  const measured = await measurePublished(
    vanillaVersion,
    coreVersion,
    directory,
  );
  let differs = false;
  for (const [name, bytes] of Object.entries(measured)) {
    const same = RELEASED_SIZES[name] === bytes;
    differs ||= !same;
    console.log(
      `${same ? "same" : "DIFFERS"}  ${name}: published ${String(bytes)}, RELEASED_SIZES ${String(RELEASED_SIZES[name])}`,
    );
  }
  if (differs) {
    console.error(
      `RELEASED_SIZES is not vanilla ${vanillaVersion} with core ${coreVersion}. Set it to the published values above, measured on the Node version in .node-version.`,
    );
    process.exitCode = 1;
  }
} finally {
  await rm(directory, { force: true, recursive: true });
}
