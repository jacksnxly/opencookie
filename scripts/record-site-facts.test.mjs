import assert from "node:assert/strict";
import { test } from "node:test";

// The change tier runs the unit tests twice, the second time with coverage.
const verifyLog = `2026-04-14T12:23:02.2446600Z \u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m124 passed\u001b[39m\u001b[22m\u001b[90m (124)\u001b[39m
2026-04-14T12:25:02.2446600Z \u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m124 passed\u001b[39m\u001b[22m\u001b[90m (124)\u001b[39m
2026-04-14T12:37:13.1532140Z G6 result integrity PASS: change tier, 2 projects, 3 contracts, 1 repeats, 6 executions.`;

test("the publication date comes from npm time for the requested version", async () => {
  const { publicationDate } = await import("./record-site-facts.mjs");
  const fetchMetadata = async (url) => {
    assert.equal(url, "https://registry.npmjs.org/@opencookie-dev%2fvanilla");
    return {
      ok: true,
      json: async () => ({
        "dist-tags": { latest: "1.2.4" },
        time: {
          "1.2.3": "2026-04-14T23:59:50.123Z",
          "1.2.4": "2026-04-20T13:00:00.000Z",
        },
      }),
    };
  };
  assert.equal(await publicationDate("1.2.3", fetchMetadata), "2026-04-14");
  await assert.rejects(
    publicationDate("1.2.2", fetchMetadata),
    /publication time/u,
  );
});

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
    () =>
      parseVerifyLog(
        verifyLog.replace(/124 passed(.*?)\(124\)/u, "123 passed$1(123)"),
      ),
    /unit/u,
  );
  assert.throws(() => parseVerifyLog(""), /unit/u);
  assert.throws(
    () => parseVerifyLog(verifyLog.replace("integrity PASS", "integrity FAIL")),
    /browser/u,
  );
});
