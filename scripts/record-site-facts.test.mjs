import assert from "node:assert/strict";
import { test } from "node:test";

const verifyLog = `verify\tVerify the change tier\t2026-04-14T12:23:02.2446600Z  Tests  124 passed (124)
verify\tVerify the change tier\t2026-04-14T12:37:13.1532140Z G6 result integrity PASS: change tier, 2 projects, 3 contracts, 1 repeats, 6 executions.`;

test("the facts recorder reads the unit total and G6 executions from verify output", async () => {
  const { parseVerifyLog } = await import("./record-site-facts.mjs");
  assert.deepEqual(parseVerifyLog(verifyLog), {
    unitTests: 124,
    browserRuns: 6,
  });
  assert.throws(
    () =>
      parseVerifyLog(verifyLog.replace("124 passed", "1 failed | 123 passed")),
    /unit/u,
  );
  assert.throws(
    () => parseVerifyLog(verifyLog.replace("integrity PASS", "integrity FAIL")),
    /browser/u,
  );
});
