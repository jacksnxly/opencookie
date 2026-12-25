#!/usr/bin/env node

import { spawn } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  combineMutationReports,
  countMutants,
  mutatedFiles,
  mutationPartConfig,
} from "./mutation-parts-lib.mjs";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const config = JSON.parse(
  await readFile(path.join(repositoryRoot, "stryker.config.json"), "utf8"),
);

/** Tests every mutant of one part. */
async function run(part) {
  const partConfig = mutationPartConfig(config, part);
  const file = `reports/mutation-parts/config/${part}.json`;
  await mkdir(path.join(repositoryRoot, path.dirname(file)), {
    recursive: true,
  });
  await writeFile(path.join(repositoryRoot, file), JSON.stringify(partConfig));
  return new Promise((resolve) => {
    const child = spawn("pnpm", ["exec", "stryker", "run", file], {
      cwd: repositoryRoot,
      stdio: "inherit",
    });
    child.once("error", (error) => {
      console.error(error.message);
      resolve(1);
    });
    child.once("exit", (code, signal) => {
      resolve(signal === null ? (code ?? 1) : 1);
    });
  });
}

/** Adds the reports in a directory up to one score and holds the minimum. */
async function check(directory) {
  const reports = {};
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    reports[path.basename(entry.name, ".json")] = JSON.parse(
      await readFile(path.join(directory, entry.name), "utf8"),
    );
  }
  const files = await mutatedFiles(config, repositoryRoot);
  const result = combineMutationReports({
    config,
    expected: await countMutants(repositoryRoot, files),
    reports,
    sourceOf(file) {
      try {
        return readFileSync(path.join(repositoryRoot, file), "utf8");
      } catch {
        return undefined;
      }
    },
  });
  for (const { counts, name, score, total } of [
    ...result.parts,
    { ...result, name: "all" },
  ]) {
    console.log(
      `${name}: ${String(total)} mutants, score ${score.toFixed(2)}, ${JSON.stringify(counts)}`,
    );
  }
  for (const problem of result.problems) console.error(`FAIL ${problem}`);
  if (result.problems.length > 0) return 1;
  console.log(
    `MUTATION PASS: ${result.score.toFixed(2)}, minimum ${String(result.minimum)}`,
  );
  return 0;
}

try {
  const [command, argument, ...extra] = process.argv.slice(2);
  const commands = { check, run };
  if (
    !Object.hasOwn(commands, command ?? "") ||
    argument === undefined ||
    extra.length > 0
  ) {
    throw new Error(
      "Usage: node scripts/mutation-parts.mjs run <part> | check <directory>",
    );
  }
  process.exitCode = await commands[command](argument);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
