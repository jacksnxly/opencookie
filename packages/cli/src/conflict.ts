/** Existing project files differ from the safe generated contents. @public */
export class CliConflictError extends Error {
  public readonly paths: readonly string[];
  public readonly hint?: string;

  public constructor(paths: readonly string[], hint?: string) {
    const message =
      `OpenCookie did not overwrite existing files: ${paths.join(", ")}. ` +
      (hint ??
        "Back up these paths outside the project. Restore edited entries from version control, move conflicting generated files aside, then run init again.");
    super(paths.length === 0 && hint !== undefined ? hint : message);
    this.name = "CliConflictError";
    this.paths = Object.freeze([...paths]);
    if (hint !== undefined) this.hint = hint;
  }
}
