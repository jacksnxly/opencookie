import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const script = path.join(repositoryRoot, "scripts/unit-tests.mjs");

// Runs `pnpm test` with these arguments against a stand-in pnpm that records
// each call and answers Vitest with the given exit code, so no test runs.
function runWith(args, vitestExit = 0) {
  const directory = mkdtempSync(path.join(tmpdir(), "unit-tests-args-"));
  try {
    const log = path.join(directory, "calls.log");
    writeFileSync(log, "");
    const fake = path.join(directory, "pnpm");
    writeFileSync(
      fake,
      [
        "#!/bin/sh",
        'printf "%s\\n" "$*" >> "$OC_FAKE_PNPM_LOG"',
        'if [ "$1" = "exec" ]; then exit "$OC_FAKE_VITEST_EXIT"; fi',
        "exit 0",
        "",
      ].join("\n"),
    );
    chmodSync(fake, 0o755);
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd: repositoryRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        OC_FAKE_PNPM_LOG: log,
        OC_FAKE_VITEST_EXIT: String(vitestExit),
        PATH: `${directory}${path.delimiter}${process.env.PATH ?? ""}`,
      },
    });
    const calls = readFileSync(log, "utf8").split("\n").filter(Boolean);
    return { calls, status: result.status };
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}

describe("pnpm test's arguments", () => {
  const coreFile =
    "packages/core/src/auto/auto-reconcile-failed-enforcement.test.ts";

  it("hands Vitest a file named after a --, so only that file runs", () => {
    const { calls } = runWith(["--", coreFile]);
    assert.deepEqual(calls, [`exec vitest run ${coreFile}`]);
  });

  it("hands Vitest a flag named after a -- as a flag", () => {
    const { calls } = runWith([coreFile, "--", "--maxWorkers=2"]);
    assert.deepEqual(calls, [`exec vitest run ${coreFile} --maxWorkers=2`]);
  });

  it("exits with Vitest's exit code", () => {
    assert.equal(runWith([coreFile], 3).status, 3);
  });
});
