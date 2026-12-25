import assert from "node:assert/strict";
import { test } from "node:test";

import { CheckerFacade } from "../node_modules/@stryker-mutator/core/dist/src/checker/checker-facade.js";

// The full mutation run hands every mutant to the type checker in one message.
// With the ids of all covering tests in it, that message outgrew the longest
// string Node can build, and the run stopped before its first mutant.
const coveredBy = Array.from({ length: 50 }, (_, index) => `test ${index}`);
const plan = (id) => ({
  mutant: {
    id,
    fileName: "a.ts",
    replacement: "false",
    location: { start: { line: 0, column: 0 }, end: { line: 0, column: 4 } },
    coveredBy,
    killedBy: ["test 1"],
  },
});

for (const [method, answer, expected] of [
  ["group", [["1", "2"]], (plans) => [plans]],
  [
    "check",
    { 1: { status: "passed" }, 2: { status: "passed" } },
    (plans) => plans.map((entry) => [entry, { status: "passed" }]),
  ],
]) {
  test(`${method} sends the type checker the mutants without their test ids`, async () => {
    const sent = [];
    const facade = new CheckerFacade(() => ({
      [method]: async (_name, mutants) => {
        sent.push(...mutants);
        return answer;
      },
    }));
    const plans = [plan("1"), plan("2")];

    const result = await facade[method]("typescript", plans);

    assert.deepEqual(
      sent.map((mutant) => Object.keys(mutant).sort()),
      plans.map(() => ["fileName", "id", "location", "replacement"]),
    );
    assert.deepEqual(result, expected(plans));
    assert.equal(plans[0].mutant.coveredBy, coveredBy, "the plan keeps them");
  });
}
