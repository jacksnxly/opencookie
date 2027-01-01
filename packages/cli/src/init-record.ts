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

// Vite's default resolve.extensions, in lookup order.
export const viteExtensions = [
  ".mjs",
  ".js",
  ".mts",
  ".ts",
  ".jsx",
  ".tsx",
  ".json",
] as const;

// Extensionless imports and .js imports of TypeScript can resolve to a sibling.
export async function checkModuleSiblings(
  fs: FileSystemPort,
  files: readonly GeneratedFile[],
) {
  const extensions = [
    ...viteExtensions,
    ".cjs",
    ".cts",
    ".svelte",
    ".vue",
    ".astro",
  ];
  for (const { path } of files) {
    const stem = path.replace(/\.(?:tsx?|mjs|svelte)$/u, "");
    if (stem === path) continue;
    for (const extension of extensions) {
      const sibling = stem + extension;
      if (sibling !== path && (await fs.exists(sibling)))
        throw new CliConflictError(
          [sibling],
          "Move this module aside so imports resolve to " +
            path +
            ", then run init again.",
        );
    }
  }
}
