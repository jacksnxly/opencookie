import { spawn, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));

export function isTestFile(file) {
  return /\.test\.tsx?$/u.test(file);
}

// pnpm passes a -- after the script name through, and Vitest would ignore the
// file filters that follow it, so `pnpm test -- <file>` would run every test.
export function vitestArguments(argv) {
  return argv.filter((arg) => arg !== "--");
}

function positionals(args) {
  return args
    .filter((arg) => !arg.startsWith("-"))
    .map((arg) => arg.replace(/^\.\//u, ""));
}

function owner(arg, workspace) {
  let best;
  for (const pkg of workspace) {
    if (
      arg.startsWith(`${pkg.dir}/`) &&
      (!best || pkg.dir.length > best.dir.length)
    ) {
      best = pkg;
    }
  }
  return best;
}

function byName(workspace) {
  return new Map(workspace.map((pkg) => [pkg.name, pkg]));
}

// Dependencies first, each once, for the given package names.
function closure(names, workspace) {
  const known = byName(workspace);
  const ordered = [];
  const seen = new Set();
  const visit = (name) => {
    if (seen.has(name) || !known.has(name)) return;
    seen.add(name);
    for (const dependency of known.get(name).dependencies) visit(dependency);
    ordered.push(name);
  };
  for (const name of names) visit(name);
  return ordered;
}

export function neededPackages(args, workspace) {
  const filters = positionals(args);
  const owners = filters.map((filter) => owner(filter, workspace));
  if (filters.length > 0 && owners.every(Boolean)) {
    const dependencies = owners.flatMap((pkg) => pkg.dependencies);
    return closure(dependencies, workspace);
  }
  const dependedOn = workspace.flatMap((pkg) => pkg.dependencies);
  return closure(dependedOn, workspace);
}

export function isStale(pkg, workspace) {
  const known = byName(workspace);
  if (pkg.exports.some((entry) => entry.mtime === null)) return true;
  if (pkg.exports.length === 0) return false;
  const oldestBuild = Math.min(...pkg.exports.map((entry) => entry.mtime));
  return closure([pkg.name], workspace).some((name) =>
    known
      .get(name)
      .sourceFiles.some(
        (source) => !isTestFile(source.file) && source.mtime > oldestBuild,
      ),
  );
}

export function planBuilds(args, workspace) {
  const known = byName(workspace);
  const needed = neededPackages(args, workspace);
  const stale = needed.filter((name) => isStale(known.get(name), workspace));
  return { needed, stale };
}

function listFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") files.push(...listFiles(full));
    } else {
      files.push(full);
    }
  }
  return files;
}

function mtimeOrNull(file) {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

function exportTargets(exportsField) {
  const targets = [];
  const walk = (value) => {
    if (typeof value === "string") {
      if (value.includes("*") || !value.includes("/dist/")) return;
      targets.push(value);
    } else if (value && typeof value === "object") {
      for (const inner of Object.values(value)) walk(inner);
    }
  };
  walk(exportsField);
  return [...new Set(targets)].filter(
    (target) => !target.endsWith(".d.ts") && !target.endsWith(".d.cts"),
  );
}

export function readWorkspace(root = repositoryRoot) {
  const manifests = listFiles(path.join(root, "packages")).filter(
    (file) => path.basename(file) === "package.json",
  );
  const manifestsByName = manifests.map((file) => ({
    file,
    json: JSON.parse(readFileSync(file, "utf8")),
  }));
  const names = new Set(manifestsByName.map(({ json }) => json.name));
  return manifestsByName.map(({ file, json }) => {
    const dir = path
      .relative(root, path.dirname(file))
      .split(path.sep)
      .join("/");
    const dependencies = [
      ...Object.keys(json.dependencies ?? {}),
      ...Object.keys(json.peerDependencies ?? {}),
      ...Object.keys(json.devDependencies ?? {}),
    ].filter((name) => names.has(name) && name !== json.name);
    const srcDirectory = path.join(root, dir, "src");
    let sources;
    try {
      sources = listFiles(srcDirectory);
    } catch {
      sources = [];
    }
    return {
      name: json.name,
      dir,
      dependencies: [...new Set(dependencies)],
      exports: exportTargets(json.exports).map((target) => {
        const full = path.join(root, dir, target);
        return { file: full, mtime: mtimeOrNull(full) };
      }),
      sourceFiles: sources
        .filter((file) => !isTestFile(file))
        .map((file) => ({ file, mtime: statSync(file).mtimeMs })),
    };
  });
}

function main() {
  const args = vitestArguments(process.argv.slice(2));
  const workspace = readWorkspace();
  const { needed, stale } = planBuilds(args, workspace);
  if (stale.length > 0) {
    console.log(
      `pnpm test: building ${stale.join(", ")} first (their build is missing or older than their source; needed by the selected tests: ${needed.join(", ")}).`,
    );
    for (const name of stale) {
      const build = spawnSync("pnpm", ["--filter", name, "run", "build"], {
        cwd: repositoryRoot,
        stdio: "inherit",
      });
      if (build.status !== 0) process.exit(build.status ?? 1);
    }
  }
  const child = spawn("pnpm", ["exec", "vitest", "run", ...args], {
    cwd: repositoryRoot,
    stdio: "inherit",
  });
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => child.kill(signal));
  }
  child.on("exit", (code, signal) => {
    process.exit(code ?? (signal ? 128 + (signal === "SIGINT" ? 2 : 15) : 1));
  });
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
