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
export function mutationPartConfig(config, part, named = NAMED_PARTS) {
  const parts = mutationParts(config, named);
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

/**
 * What tells one mutant of a file from another, in Stryker's report. A mutant
 * that only a report ignores is another one, so no setting can leave it out.
 */
export function mutantKey({ location, mutatorName, replacement, status }) {
  const { end, start } = location;
  const range = [start.line, start.column, end.line, end.column].join(":");
  const ignored = status === "Ignored" ? "ignored " : "";
  return `${ignored}${range} ${mutatorName} ${replacement}`;
}

/** The mutants Stryker makes of each file, without running a test. */
export async function listMutants(root, files) {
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
  // No mutator is left out; a mutant is ignored only by a comment in the file.
  const options = { excludedMutations: [], ignorers: [], plugins: null };
  // Stryker counts lines and columns from 0, its report from 1.
  const shift = ({ column, line }) => ({ column: column + 1, line: line + 1 });
  const known = {};
  for (const name of files) {
    const content = await readFile(path.join(root, name), "utf8");
    const { mutants } = await instrumenter.instrument(
      [{ content, mutate: true, name }],
      options,
    );
    known[name] = mutants
      .map(({ location: { end, start }, ...mutant }) =>
        mutantKey({
          ...mutant,
          location: { end: shift(end), start: shift(start) },
        }),
      )
      .sort();
  }
  return known;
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

/** Whether a report's settings hold the given ones; the tool adds defaults. */
function holds(actual, wanted) {
  if (wanted === null || typeof wanted !== "object" || Array.isArray(wanted)) {
    return isDeepStrictEqual(actual, wanted);
  }
  return Object.entries(wanted).every(([key, value]) =>
    holds(actual?.[key], value),
  );
}

/**
 * Adds the reports of all parts up to the one score the minimum applies to.
 * Each expected mutant needs exactly one result, from this checkout's code,
 * tests and settings; anything else is a problem.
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
    Object.keys(expected).map((file) => [file, []]),
  );
  const all = {};
  const summaries = [];

  for (const name of Object.keys(parts)) {
    const report = reports[name];
    if (report === undefined) {
      problems.push(`${name}: no report`);
      continue;
    }
    // Every related test, and nothing from an earlier run.
    const settings = {
      ...mutationPartConfig(config, name, named),
      incremental: false,
      testFiles: [],
    };
    for (const [key, value] of Object.entries(settings)) {
      if (!holds(report.config[key], value)) {
        problems.push(`${name}: ran with other settings: ${key}`);
      }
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
      if (Object.hasOwn(results, file)) {
        results[file].push(...mutants.map(mutantKey));
      } else problems.push(`${file}: not part of the full run`);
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

  for (const [file, known] of Object.entries(expected)) {
    if (!isDeepStrictEqual(results[file].sort(), known)) {
      problems.push(
        `${file}: not each of its ${String(known.length)} mutants has one result`,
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
