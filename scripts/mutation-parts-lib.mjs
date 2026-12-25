import { realpathSync } from "node:fs";
import { glob, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const core = (...files) =>
  Object.freeze(files.map((file) => `packages/core/src/domain/${file}.ts`));
const cli = (...files) =>
  Object.freeze(files.map((file) => `packages/cli/src/${file}.ts`));

/** The slow files, in parts of under two hours. The rest is a part too. */
export const NAMED_PARTS = Object.freeze({
  "core-define-policy": core("policy-catalogue/define-policy"),
  "core-resource-policy": core(
    "policy-catalogue/resource-policy",
    "policy-catalogue/sha256",
  ),
  "core-record": core(
    "consent-decisioning/consent-record",
    "consent-decisioning/evaluate-consent",
  ),
  "core-decision": core(
    "consent-decisioning/plan-reconsent",
    "consent-decisioning/record-decision",
  ),
  "core-enforcement": core(
    "consent-evidence/project-receipt",
    "privacy-preference-resolution/resolve-gpc-restrictions",
    "privacy-preference-resolution/resolve-gpc-signal",
    "terminal-enforcement/diff-effective-access",
    "terminal-enforcement/region-profile",
    "terminal-enforcement/resolve-effective-access",
  ),
  "cli-server": cli(
    "operator-escape",
    "operator-server",
    "operator-session",
    "serve-command",
    "serve-node",
  ),
});

/**
 * The files each part changes, as Stryker `mutate` patterns. `rest` is the
 * whole configured set without the named files, so a new file is in it.
 */
export function mutationParts(config, named = NAMED_PARTS) {
  const rest = [
    ...config.mutate,
    ...Object.values(named)
      .flat()
      .map((file) => `!${file}`),
  ];
  return { ...named, rest };
}

/** Stryker's configuration for one part: only its files, and no minimum. */
export function mutationPartConfig(config, part) {
  const parts = mutationParts(config);
  if (!Object.hasOwn(parts, part)) {
    throw new Error(
      `Unknown mutation part ${part}. Parts: ${Object.keys(parts).join(", ")}.`,
    );
  }
  return {
    ...config,
    mutate: parts[part],
    jsonReporter: { fileName: `reports/mutation-parts/${part}.json` },
    thresholds: { ...config.thresholds, break: null },
  };
}

/** The files the full run changes, from the configured patterns in order. */
export async function mutatedFiles(config, root) {
  let files = [];
  for (const pattern of config.mutate) {
    if (pattern.startsWith("!")) {
      const left = (file) => !path.matchesGlob(file, pattern.slice(1));
      files = files.filter(left);
      continue;
    }
    for await (const file of glob(pattern, { cwd: root })) {
      files.push(file.split(path.sep).join("/"));
    }
  }
  return [...new Set(files)].sort();
}

/** How many mutants Stryker makes of each file, without running a test. */
export async function countMutants(root, files) {
  const core = realpathSync(
    path.join(root, "node_modules/@stryker-mutator/core/package.json"),
  );
  const { Instrumenter } = await import(
    pathToFileURL(createRequire(core).resolve("@stryker-mutator/instrumenter"))
      .href
  );
  const silent = () => undefined;
  const instrumenter = new Instrumenter({
    debug: silent,
    info: silent,
    isDebugEnabled: () => false,
    warn: silent,
  });
  // Mutants that settings ignore are in a report too, so the count needs none.
  const options = { excludedMutations: [], ignorers: [], plugins: null };
  const counts = {};
  for (const name of files) {
    const content = await readFile(path.join(root, name), "utf8");
    const { mutants } = await instrumenter.instrument(
      [{ content, mutate: true, name }],
      options,
    );
    counts[name] = mutants.length;
  }
  return counts;
}

const CAUGHT = ["Killed", "Timeout"];
// Stryker leaves crashed test runs out of its score. Here they count as not
// caught, so a crash cannot raise the score.
const NOT_CAUGHT = ["Survived", "NoCoverage", "RuntimeError"];
const NOT_COUNTED = ["CompileError", "Ignored"];
const KNOWN = new Set([...CAUGHT, ...NOT_CAUGHT, ...NOT_COUNTED]);

function summarize(name, counts) {
  const sum = (statuses) =>
    statuses.reduce((total, status) => total + (counts[status] ?? 0), 0);
  const caught = sum(CAUGHT);
  const counted = caught + sum(NOT_CAUGHT);
  return {
    counts,
    name,
    score: counted === 0 ? 0 : (100 * caught) / counted,
    total: sum(Object.keys(counts)),
  };
}

/**
 * Adds the reports of all parts up to the one score the minimum applies to.
 * Each expected mutant needs exactly one result, from this checkout's code and
 * tests; anything else is a problem.
 */
export function combineMutationReports({
  config,
  expected,
  named = NAMED_PARTS,
  reports,
  sourceOf,
}) {
  const minimum = config.thresholds.break;
  if (typeof minimum !== "number") {
    throw new Error("stryker.config.json sets no minimum score.");
  }
  const parts = mutationParts(config, named);
  const problems = Object.keys(reports)
    .filter((name) => !Object.hasOwn(parts, name))
    .map((name) => `${name}: a report of no known part`);
  const results = Object.fromEntries(
    Object.keys(expected).map((file) => [file, 0]),
  );
  const all = {};
  const summaries = [];

  for (const [name, mutate] of Object.entries(parts)) {
    const report = reports[name];
    if (report === undefined) {
      problems.push(`${name}: no report`);
      continue;
    }
    if (!isDeepStrictEqual(report.config.mutate, [...mutate])) {
      problems.push(`${name}: ran on other files than its own`);
    }
    if (report.config.incremental !== false) {
      problems.push(`${name}: may hold results of an earlier run`);
    }
    const tests = Object.entries(report.testFiles);
    if (tests.length === 0) problems.push(`${name}: ran without tests`);
    for (const [file, { source }] of [
      ...Object.entries(report.files),
      ...tests,
    ]) {
      if (source === undefined || source !== sourceOf(file)) {
        problems.push(`${name}: ${file} differs from this checkout`);
      }
    }
    const counts = {};
    for (const [file, { mutants }] of Object.entries(report.files)) {
      if (Object.hasOwn(results, file)) results[file] += mutants.length;
      else problems.push(`${file}: not part of the full run`);
      for (const { status } of mutants) {
        counts[status] = (counts[status] ?? 0) + 1;
        all[status] = (all[status] ?? 0) + 1;
      }
    }
    summaries.push(summarize(name, counts));
    for (const status of Object.keys(counts)) {
      if (!KNOWN.has(status)) problems.push(`${name}: result ${status}`);
    }
  }

  for (const [file, count] of Object.entries(results)) {
    if (count !== expected[file]) {
      problems.push(
        `${file}: ${String(count)} of ${String(expected[file])} mutants`,
      );
    }
  }
  const { counts, score, total } = summarize("all", all);
  if (score < minimum) {
    problems.push(
      `the score ${score.toFixed(2)} is below the minimum ${String(minimum)}`,
    );
  }
  return { counts, minimum, parts: summaries, problems, score, total };
}
