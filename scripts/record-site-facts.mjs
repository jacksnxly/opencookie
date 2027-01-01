import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify, stripVTControlCharacters } from "node:util";

const root = resolve(import.meta.dirname, "..");
const exec = promisify(execFile);
const repo = "jacksnxly/opencookie";

function soleCount(log, regex, failure, label) {
  assert.ok(!failure.test(log), `The verify job has a failed ${label}`);
  const counts = new Set([...log.matchAll(regex)].map((match) => match[1]));
  assert.equal(
    counts.size,
    1,
    `Expected one distinct ${label} total in the verify job`,
  );
  const count = Number([...counts][0].replaceAll(",", ""));
  assert.ok(Number.isSafeInteger(count) && count > 0, `Invalid ${label} total`);
  return count;
}

export function parseVerifyLog(raw) {
  const log = stripVTControlCharacters(raw);
  return {
    unitTests: soleCount(
      log,
      /\bTests\s+([\d,]+) passed \(\1\)\s*$/gmu,
      /\bTests\s+[\d,]+ failed/u,
      "unit test",
    ),
    browserRuns: soleCount(
      log,
      /\bG6 result integrity PASS: change tier,[^\n]*?, ([\d,]+) executions\.\s*$/gmu,
      /\bG6 result integrity FAIL/u,
      "browser execution",
    ),
  };
}

async function git(...args) {
  return (await exec("git", args, { cwd: root })).stdout.trim();
}

async function gh(...args) {
  return (await exec("gh", args, { cwd: root, maxBuffer: 32 * 1024 * 1024 }))
    .stdout;
}

export async function publicationDate(version, fetchMetadata = fetch) {
  const metadata = await fetchMetadata(
    "https://registry.npmjs.org/@opencookie-dev%2fvanilla",
  );
  assert.ok(
    metadata.ok,
    `Could not read the public npm registry (HTTP ${metadata.status})`,
  );
  const { time } = await metadata.json();
  const published = time?.[version];
  assert.ok(
    typeof published === "string" && Number.isFinite(Date.parse(published)),
    `Missing npm publication time for vanilla ${version}`,
  );
  return new Date(published).toISOString().slice(0, 10);
}

async function record([runId, option, version, ...extra]) {
  assert.ok(
    /^\d+$/u.test(runId ?? "") &&
      option === "--version" &&
      /^\d+\.\d+\.\d+$/u.test(version ?? "") &&
      extra.length === 0,
    "Usage: node scripts/record-site-facts.mjs <run id> --version <version>",
  );
  const tag = `refs/tags/@opencookie-dev/vanilla@${version}`;
  const commit = await git("rev-parse", "--verify", `${tag}^{commit}`);
  const date = await publicationDate(version);
  const cli = JSON.parse(
    await git("show", `${commit}:packages/cli/package.json`),
  );
  assert.equal(cli.name, "opencookie");
  assert.match(cli.version, /^\d+\.\d+\.\d+$/u);
  const run = JSON.parse(
    await gh(
      "run",
      "view",
      runId,
      "--repo",
      repo,
      "--json",
      "headSha,status,conclusion,createdAt,url,jobs",
    ),
  );
  assert.equal(run.status, "completed", "GitHub run is unfinished");
  assert.equal(run.conclusion, "success", "GitHub run did not succeed");
  assert.equal(run.url, `https://github.com/${repo}/actions/runs/${runId}`);
  assert.match(run.headSha, /^[a-f0-9]{40}$/u);
  if (run.headSha !== commit) {
    await git("diff", "--quiet", commit, run.headSha, "--").catch((error) => {
      throw new Error(
        "The run commit must be present locally and have the same tree as the release.",
        { cause: error },
      );
    });
  }
  const jobs = run.jobs.filter(({ name }) => name === "verify");
  assert.equal(jobs.length, 1, "Expected one verify job");
  assert.equal(jobs[0].conclusion, "success", "The verify job did not succeed");
  const counts = parseVerifyLog(
    await gh("api", `repos/${repo}/actions/jobs/${jobs[0].databaseId}/logs`),
  );
  const runDate = new Date(run.createdAt).toISOString().slice(0, 10);
  const evidence = (count) => ({ count, date: runDate, run: run.url });
  const result = {
    version,
    date,
    commit,
    cliVersion: cli.version,
    unitTests: evidence(counts.unitTests),
    browserRuns: evidence(counts.browserRuns),
  };
  const path = resolve(root, "apps/site/facts.json");
  const previous = await readFile(path, "utf8");
  const next = JSON.stringify(result, null, 2) + "\n";
  if (next !== previous) await writeFile(path, next);
  console.log(
    `Site facts ${next === previous ? "already match" : "recorded from"} GitHub run ${runId}.`,
  );
}

if (import.meta.main) {
  await record(process.argv.slice(2)).catch((error) => {
    console.error(`[record-site-facts] ${error.message}`);
    process.exitCode = 1;
  });
}
