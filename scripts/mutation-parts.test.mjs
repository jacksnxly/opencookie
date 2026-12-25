import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  combineMutationReports,
  countMutants,
  mutatedFiles,
  mutationPartConfig,
  mutationParts,
} from "./mutation-parts-lib.mjs";

const read = (file) => readFile(new URL(`../${file}`, import.meta.url), "utf8");
const root = fileURLToPath(new URL("../", import.meta.url));
const config = JSON.parse(await read("stryker.config.json"));

test("the parts together are exactly the files the full run changes", async () => {
  const parts = mutationParts(config);
  const names = Object.keys(parts);
  const named = names.slice(0, -1).flatMap((name) => parts[name]);
  assert.equal(names.at(-1), "rest");
  assert.equal(new Set(named).size, named.length, "no file is in two parts");
  // What no part names is in the rest, so a new source file is never left out.
  assert.deepEqual(parts.rest, [
    ...config.mutate,
    ...named.map((file) => `!${file}`),
  ]);
  const matches = (file, pattern) => path.matchesGlob(file, pattern);
  for (const file of named) {
    await access(new URL(`../${file}`, import.meta.url));
    const included = config.mutate.filter((pattern) => pattern[0] !== "!");
    const excluded = config.mutate.filter((pattern) => pattern[0] === "!");
    assert.ok(
      included.some((pattern) => matches(file, pattern)) &&
        !excluded.some((pattern) => matches(file, pattern.slice(1))),
      `${file} is not part of the full run`,
    );
  }
});

test("a part keeps every setting but its files, its report and the minimum", () => {
  const { jsonReporter, mutate, thresholds, ...rest } = mutationPartConfig(
    config,
    "core-record",
  );
  const { thresholds: whole, ...expected } = config;
  delete expected.mutate;
  assert.deepEqual(rest, expected);
  assert.deepEqual(mutate, mutationParts(config)["core-record"]);
  assert.deepEqual(jsonReporter, {
    fileName: "reports/mutation-parts/core-record.json",
  });
  // The minimum applies to all parts together.
  assert.deepEqual(thresholds, { ...whole, break: null });
  assert.throws(
    () => mutationPartConfig(config, "core-recrod"),
    /core-recrod/u,
  );
});

test("CI runs every part and then adds them up", async () => {
  const workflow = await read(".github/workflows/ci.yml");
  const job = (id) =>
    new RegExp(`^ {2}${id}:\\n((?: {4}.*\\n|\\n)*)`, "mu").exec(workflow)?.[1];
  const run = job("release-mutation-part");
  assert.ok(run, "ci.yml has a release-mutation-part job");
  const matrix = /^ {8}part:\n((?: {10}- \S+\n)+)/mu.exec(run)?.[1];
  assert.deepEqual(
    [...(matrix ?? "").matchAll(/- (\S+)/gu)].map(([, name]) => name),
    Object.keys(mutationParts(config)),
  );
  assert.match(run, /^ {6}fail-fast: false$/mu);
  assert.match(run, /^ {8}run: pnpm build:packages$/mu);
  assert.match(
    run,
    /^ {8}run: node scripts\/mutation-parts\.mjs run \$\{\{ matrix\.part \}\}$/mu,
  );
  // Every mutant is tested again; nothing comes from an earlier run.
  assert.doesNotMatch(run, /actions\/cache|incremental/u);
  const check = job("release-mutation");
  assert.ok(check, "ci.yml has a release-mutation job");
  assert.match(check, /^ {4}needs: release-mutation-part$/mu);
  assert.match(check, /^ {8}run: pnpm install --frozen-lockfile$/mu);
  assert.match(
    check,
    /^ {8}run: node scripts\/mutation-parts\.mjs check reports\/mutation-parts$/mu,
  );
  // The step the release gates leave out is the one these jobs run.
  assert.match(
    job("release-gates"),
    /verify-tier\.mjs release --skip mutation --skip browser /u,
  );
  assert.doesNotMatch(run + check, /continue-on-error/u);
});

test("every mutant of the full run is counted before the sum", async () => {
  const files = await mutatedFiles(config, root);
  assert.ok(files.includes("packages/cli/src/evidence-log.ts"));
  assert.ok(files.every((file) => !file.endsWith(".test.ts")));
  const record =
    "packages/core/src/domain/consent-decisioning/consent-record.ts";
  const types = "packages/core/src/domain/shared/processing-restriction.ts";
  const counts = await countMutants(root, [record, types]);
  assert.ok(counts[record] > 100, String(counts[record]));
  assert.equal(counts[types], 0, "a file of types holds nothing to change");
});

const small = {
  mutate: ["src/**/*.ts"],
  thresholds: { high: 85, low: 85, break: 85 },
};
const named = { one: ["src/a.ts"], two: ["src/b.ts", "src/c.ts"] };
const sources = {
  "src/a.ts": "a",
  "src/b.ts": "b",
  "src/c.ts": "c",
  "src/d.ts": "d",
  "src/types.ts": "types",
  "src/a.test.ts": "test",
};
const expected = {
  "src/a.ts": 89,
  "src/b.ts": 5,
  "src/c.ts": 12,
  "src/d.ts": 7,
  "src/types.ts": 0,
};
const mutants = (counts) =>
  Object.entries(counts).flatMap(([status, count]) =>
    Array.from({ length: count }, () => ({ status })),
  );
function report(part, files) {
  return {
    config: { mutate: mutationParts(small, named)[part], incremental: false },
    files: Object.fromEntries(
      Object.entries(files).map(([file, counts]) => [
        file,
        { source: sources[file], mutants: mutants(counts) },
      ]),
    ),
    testFiles: { "src/a.test.ts": { source: "test" } },
  };
}
const good = () => ({
  one: report("one", { "src/a.ts": { Killed: 80, CompileError: 9 } }),
  two: report("two", {
    "src/b.ts": { Timeout: 5 },
    "src/c.ts": { Survived: 10, NoCoverage: 2 },
  }),
  rest: report("rest", { "src/d.ts": { Killed: 3, Ignored: 4 } }),
});
const combine = (reports, counts = expected, minimum = 85) =>
  combineMutationReports({
    config: { ...small, thresholds: { break: minimum } },
    expected: counts,
    named,
    reports,
    sourceOf: (file) => sources[file],
  });

test("one score counts the mutants of all parts", () => {
  const result = combine(good());
  assert.deepEqual(result.problems, []);
  assert.equal(result.total, 113);
  assert.equal(result.score, 88);
  // Part two alone is far below the minimum; only the sum has to reach it.
  assert.ok(result.parts.find(({ name }) => name === "two").score < 85);
});

for (const status of ["Survived", "NoCoverage", "RuntimeError"]) {
  test(`${status} counts as not caught`, () => {
    const reports = good();
    reports.one.files["src/a.ts"].mutants.push(...mutants({ [status]: 4 }));
    const { problems } = combine(reports, { ...expected, "src/a.ts": 93 });
    assert.deepEqual(problems, ["the score 84.62 is below the minimum 85"]);
  });
}

const fails = (name, change, ...expectedProblems) =>
  test(`the sum fails on ${name}`, () => {
    const reports = good();
    change(reports);
    assert.deepEqual(combine(reports).problems, expectedProblems);
  });

fails(
  "a missing part",
  (reports) => {
    delete reports.rest;
  },
  "rest: no report",
  "src/d.ts: 0 of 7 mutants",
);
fails(
  "a report of no known part",
  (reports) => {
    reports.three = report("one", {});
  },
  "three: a report of no known part",
);
fails(
  "a part that ran on other files than its own",
  ({ rest }) => {
    rest.config.mutate = ["src/d.ts"];
  },
  "rest: ran on other files than its own",
);
fails(
  "a part that reused earlier results",
  ({ rest }) => {
    rest.config.incremental = true;
  },
  "rest: may hold results of an earlier run",
);
fails(
  "a file without a result",
  ({ two }) => {
    delete two.files["src/b.ts"];
  },
  "src/b.ts: 0 of 5 mutants",
);
fails(
  "a mutant without a result",
  ({ one }) => {
    one.files["src/a.ts"].mutants.pop();
  },
  "src/a.ts: 88 of 89 mutants",
);
fails(
  "a file counted twice",
  ({ rest }) => {
    rest.files["src/b.ts"] = report("two", { "src/b.ts": { Killed: 5 } }).files[
      "src/b.ts"
    ];
  },
  "src/b.ts: 10 of 5 mutants",
);
fails(
  "a file the full run leaves out",
  ({ rest }) => {
    rest.files["src/a.test.ts"] = { source: "test", mutants: [] };
  },
  "src/a.test.ts: not part of the full run",
);
fails(
  "a report about other source code",
  ({ rest }) => {
    rest.files["src/d.ts"].source = "older";
  },
  "rest: src/d.ts differs from this checkout",
);
fails(
  "a report about other tests",
  ({ rest }) => {
    rest.testFiles["src/a.test.ts"].source = "older";
  },
  "rest: src/a.test.ts differs from this checkout",
);
fails(
  "a part that ran without tests",
  ({ rest }) => {
    rest.testFiles = {};
  },
  "rest: ran without tests",
);
fails(
  "a mutant that was never finished",
  ({ rest }) => {
    rest.files["src/d.ts"].mutants[0].status = "Pending";
  },
  "rest: result Pending",
);

test("the sum fails without a minimum to reach", () => {
  assert.throws(() => combine(good(), expected, null), /minimum/u);
});
