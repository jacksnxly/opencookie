import { CliConflictError } from "./conflict.js";
import type {
  FileSystemPort,
  SupportedFramework,
  GeneratedFile,
  InitializationPlan,
} from "./contracts.js";

export const INIT_RECORD_PATH = ".opencookie-init.json";

/** The files an earlier init recorded creating, if it left a readable record. */
export async function earlierGeneratedFiles(
  fileSystem: FileSystemPort,
): Promise<ReadonlySet<string>> {
  try {
    if (!(await fileSystem.exists(INIT_RECORD_PATH))) return new Set();
    const record = JSON.parse(await fileSystem.readFile(INIT_RECORD_PATH)) as {
      files?: unknown;
    } | null;
    return new Set(
      Array.isArray(record?.files)
        ? record.files.filter(
            (file): file is string => typeof file === "string",
          )
        : [],
    );
  } catch {
    return new Set();
  }
}

export function initRecord(
  framework: SupportedFramework,
  packages: readonly string[],
  generated: readonly GeneratedFile[],
  managedPaths: readonly string[] | undefined,
  recorded: ReadonlySet<string>,
  oldAstro: boolean,
): GeneratedFile {
  const plain = framework === "plain-html";
  // The stylesheet is editable and may be removed. Earlier records that
  // listed one retain that original path even after a manual switch.
  const earlierAssets = [...recorded].filter(
    (path) =>
      (plain && path === "opencookie-demo.js") ||
      (plain &&
        /^vendor\/opencookie\/(?:(?:panel|soft|minimal)\.css|auto\.iife\.js)$/u.test(
          path,
        )) ||
      (oldAstro && path === "src/opencookie.start.ts"),
  );
  const generatedPaths = [
    ...new Set([
      ...generated
        .map((file) => file.path)
        .filter((path) => !path.endsWith(".css")),
      ...earlierAssets,
      ...(managedPaths ?? []),
    ]),
  ].sort();
  return {
    content: `${JSON.stringify(
      {
        files: [INIT_RECORD_PATH, ...generatedPaths],
        framework,
        packages,
        schemaVersion: 1,
      },
      undefined,
      2,
    )}\n`,
    path: INIT_RECORD_PATH,
  };
}

export async function checkFiles(
  fileSystem: FileSystemPort,
  plan: InitializationPlan,
  recorded: ReadonlySet<string>,
) {
  const missing: GeneratedFile[] = [];
  const conflicts: string[] = [];
  // Files an earlier init created belong to the operator from then on: the
  // next steps ask them to edit the policy, and policy install rewrites it.
  for (const file of plan.files) {
    let fileExists: boolean;
    try {
      fileExists = await fileSystem.exists(file.path);
    } catch {
      conflicts.push(file.path);
      continue;
    }
    if (!fileExists) {
      missing.push(file);
    } else {
      try {
        if (
          (await fileSystem.readFile(file.path)) !== file.content &&
          !(file.path !== INIT_RECORD_PATH && recorded.has(file.path))
        ) {
          conflicts.push(file.path);
        }
      } catch {
        conflicts.push(file.path);
      }
    }
  }
  for (const candidate of plan.edits) {
    let candidateExists: boolean;
    try {
      candidateExists = await fileSystem.exists(candidate.path);
    } catch {
      conflicts.push(candidate.path);
      continue;
    }
    if (!candidateExists) {
      conflicts.push(candidate.path);
      continue;
    }
    try {
      if (
        (await fileSystem.readFile(candidate.path)) !==
        candidate.expectedContent
      ) {
        conflicts.push(candidate.path);
      }
    } catch {
      conflicts.push(candidate.path);
    }
  }

  return { missing, conflicts };
}

// A .js specifier takes the exact file before trying .ts or .tsx.
// Extensionless specifiers have a different search order in each build.
function precedingExtensions(
  framework: SupportedFramework,
  path: string,
): readonly string[] {
  if (framework === "next-app" || framework === "next-pages") {
    // The default production resolver tries .tsx before .ts and JavaScript.
    return path === "opencookie.config.ts" || path === "opencookie.policy.ts"
      ? [".tsx"]
      : [];
  }
  if (framework === "nuxt" && path === "opencookie-store.ts")
    return [".mjs", ".js", ".cjs", ".mts"];
  if (framework === "astro") {
    if (path === "src/opencookie.start.ts") return [".mjs", ".js", ".mts"];
    if (path === "src/opencookie.styles.ts") return [".js"];
  }
  if (
    path === "opencookie.config.ts" ||
    path === "opencookie.policy.ts" ||
    path === "src/opencookie.ts" ||
    path === "src/opencookie.tsx"
  )
    return [".js"];
  return [];
}

// The filesystem port also reports directories as existing. Only a file
// can satisfy a module import. Propagate access and confinement failures.
export async function isProjectFile(
  fs: FileSystemPort,
  path: string,
): Promise<boolean> {
  if (!(await fs.exists(path))) return false;
  try {
    await fs.readFile(path);
    return true;
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "EISDIR"
    )
      return false;
    throw error;
  }
}

export async function checkModuleSiblings(
  fs: FileSystemPort,
  framework: SupportedFramework,
  files: readonly GeneratedFile[],
) {
  for (const { path } of files) {
    for (const extension of precedingExtensions(framework, path)) {
      const sibling = path.slice(0, path.lastIndexOf(".")) + extension;
      if (await isProjectFile(fs, sibling))
        throw new CliConflictError(
          [sibling],
          "Move this module aside so imports resolve to " +
            path +
            ", then run init again.",
        );
    }
  }
}
