import type { Template, VanillaBrowserAsset } from "./templates.js";
/** Filesystem operations used by the initializer. Paths are project-relative. @public */
export interface FileSystemPort {
  readonly exists: (path: string) => Promise<boolean>;
  readonly mkdir: (path: string) => Promise<void>;
  /** Raw project bytes for checking same-origin script integrity on reruns. */
  readonly readBytes?: (path: string) => Promise<Uint8Array>;
  readonly readFile: (path: string) => Promise<string>;
  readonly replaceFile: (
    path: string,
    expectedContent: string,
    content: string,
  ) => Promise<void>;
  readonly withLock: <Result>(
    path: string,
    operation: () => Promise<Result>,
  ) => Promise<Result>;
  /**
   * Creates a file exclusively. `mode` sets its permission bits on creation,
   * so a file holding personal data can be made owner-only from the start.
   */
  readonly writeFile: (
    path: string,
    content: string,
    options?: { readonly mode?: number },
  ) => Promise<void>;
}

/** Package managers supported by OpenCookie's initializer. @public */
export type PackageManager = "bun" | "npm" | "pnpm" | "yarn";

/** Project shapes supported by OpenCookie's initializer. @public */
export type SupportedFramework =
  | "astro"
  | "next-app"
  | "next-pages"
  | "nuxt"
  | "plain-html"
  | "react-vite"
  | "sveltekit"
  | "vue-vite";

/** The disk adapter can check every path component before an entry edit. */
export interface EntryFileSystem extends FileSystemPort {
  readonly hasEntryLink?: (path: string) => Promise<boolean>;
}

/** A command selected for the consumer's package manager. @public */
export interface CommandInvocation {
  readonly args: readonly string[];
  readonly command: PackageManager;
}

/** Runs a package-manager command without a shell. @public */
export interface CommandPort {
  run(command: string, args: readonly string[], cwd: string): Promise<void>;
}

/** Runtime capabilities used by the initializer. @public */
export interface CliPorts {
  readonly command: CommandPort;
  /** Returns undefined when input ends. */
  readonly chooseTemplate?: () => Promise<Template | undefined>;
  readonly confirm: (message: string) => Promise<boolean>;
  readonly fileSystem: FileSystemPort;
  readonly loadVanillaBrowserAsset?: () => Promise<VanillaBrowserAsset>;
  readonly writeLine: (line: string) => void;
}

/** One file that the initializer intends to create. @public */
export interface GeneratedFile {
  readonly content: string;
  readonly path: string;
}

/** One existing file replacement guarded by its exact prior contents. @public */
export interface ExistingFileEdit {
  readonly content: string;
  readonly expectedContent: string;
  readonly path: string;
}

/** A complete, inspectable initialization plan. @public */
export interface InitializationPlan {
  readonly edits: readonly ExistingFileEdit[];
  readonly files: readonly GeneratedFile[];
  readonly framework: SupportedFramework;
  readonly installCommand?: CommandInvocation;
  readonly nextSteps: readonly string[];
  readonly packages: readonly string[];
  readonly packageManager: PackageManager;
  readonly projectRoot: string;
}

/** Options accepted by the `init` workflow. @public */
export interface InitializeProjectOptions {
  readonly projectRoot: string;
  readonly selfHost?: boolean;
  readonly template?: Template;
  readonly yes: boolean;
}

/** Optional delivery mode and asset source for an initialization plan. @public */
export interface PlanInitializationOptions {
  readonly loadVanillaBrowserAsset?: () => Promise<VanillaBrowserAsset>;
  readonly selfHost?: boolean;
  readonly template?: Template;
}
