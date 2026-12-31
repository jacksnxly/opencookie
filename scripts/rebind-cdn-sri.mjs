// Rebinds each build-pinned CDN snippet to the drop-in the repository builds
// now. Run it after the vanilla version or the drop-in's bytes change; then
// `node scripts/verify-cdn-sri.mjs` proves the pins against the packed file.
// A re-pin at the released version adds the vanilla README's line saying main
// runs ahead of the latest release; the version step removes it.
import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { withAheadOfReleaseLine } from "./rebind-cdn-sri-lib.mjs";
import {
  CDN_BUILD_COMMAND,
  sha384Integrity,
  validateCdnIntegrityMetadata,
} from "./verify-cdn-sri-lib.mjs";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const METADATA_PATH = "packages/adapters/vanilla/cdn-integrity.json";
const README_PATH = "packages/adapters/vanilla/README.md";
// Build-pinned snippets, and the tests that pin the snippet init generates.
// The docs pin the last published release and stay out of this list.
const PINNED_FILES = Object.freeze([
  README_PATH,
  "fixtures/plain-cdn/index.html",
  "packages/cli/src/init.ts",
  "packages/cli/src/init.test.ts",
  "packages/cli/src/wiring.test.ts",
]);

const built = spawnSync(CDN_BUILD_COMMAND.command, CDN_BUILD_COMMAND.args, {
  cwd: repositoryRoot,
  stdio: "inherit",
});
if (built.status !== 0) throw new Error("The drop-in build failed.");

const read = (relative) =>
  readFile(path.join(repositoryRoot, relative), "utf8");
const previous = validateCdnIntegrityMetadata(
  JSON.parse(await read(METADATA_PATH)),
);
const { version } = JSON.parse(
  await read("packages/adapters/vanilla/package.json"),
);
const integrity = sha384Integrity(
  await readFile(
    path.join(repositoryRoot, "packages/adapters/vanilla", previous.file),
  ),
);
const oldUrl = `${previous.package}@${previous.version}/${previous.file}`;
const newUrl = `${previous.package}@${version}/${previous.file}`;

const change = {
  versionMoved: version !== previous.version,
  integrityChanged: integrity !== previous.integrity,
};

// Every file's new text first, so a README the line cannot go into leaves
// nothing half rebound.
const updates = [];
const templatePath = "packages/cli/src/templates.ts";
const table = await read(templatePath);
let refreshed = table;
for (const name of ["panel", "soft", "minimal"]) {
  const checksum = sha384Integrity(
    await readFile(
      path.join(
        repositoryRoot,
        "packages/adapters/vanilla/templates",
        name + ".css",
      ),
    ),
  );
  const row = new RegExp(`(${name}:\\s*")sha384-[A-Za-z0-9+/]{64}"`, "u");
  if (!row.test(refreshed))
    throw new Error(`Missing template pin for ${name}.`);
  refreshed = refreshed.replace(row, `$1${checksum}"`);
}
if (refreshed !== table) updates.push([templatePath, refreshed]);

let aheadLine = "unchanged";
for (const relative of PINNED_FILES) {
  const source = await read(relative);
  let rebound = source
    .replaceAll(oldUrl, newUrl)
    .replaceAll(previous.integrity, integrity);
  if (relative === README_PATH) {
    const withLine = withAheadOfReleaseLine(rebound, change);
    if (withLine.length > rebound.length) aheadLine = "added";
    if (withLine.length < rebound.length) aheadLine = "removed";
    rebound = withLine;
  }
  if (rebound !== source) updates.push([relative, rebound]);
}
for (const [relative, rebound] of updates) {
  await writeFile(path.join(repositoryRoot, relative), rebound);
}
const metadata = validateCdnIntegrityMetadata({
  ...previous,
  integrity,
  version,
});
await writeFile(
  path.join(repositoryRoot, METADATA_PATH),
  `${JSON.stringify(metadata, null, 2)}\n`,
);
console.log(`Rebound ${oldUrl} ${previous.integrity}`);
console.log(`     to ${newUrl} ${integrity}`);
console.log(`The vanilla README's ahead-of-release line: ${aheadLine}.`);
