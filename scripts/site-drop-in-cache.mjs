import { execFile } from "node:child_process";
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { sha384Integrity } from "./verify-cdn-sri-lib.mjs";

const exec = promisify(execFile);

async function optionalRead(path) {
  try {
    return await readFile(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

async function fromPnpmStore(root, pin) {
  const store = await exec("pnpm", ["store", "path"], { cwd: root }).then(
    ({ stdout }) => stdout.trim(),
    () => undefined,
  );
  if (!store) return;
  const index = join(store, "index.db");
  if (!(await stat(index).catch(() => undefined))) return;
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(index, { readOnly: true });
  let entries;
  const key = `\t${pin.package}@${pin.version}`;
  try {
    entries = db
      .prepare(
        "SELECT data FROM package_index WHERE substr(key, -length(?)) = ?",
      )
      .all(key, key);
  } finally {
    db.close();
  }
  // The pnpm v11 index stores ASCII SHA-512 digests in its records. Only
  // accept a candidate whose bytes reproduce the original SHA-384 pin.
  for (const { data } of entries) {
    for (const [digest] of Buffer.from(data)
      .toString("latin1")
      .matchAll(/[a-f0-9]{128}/gu)) {
      const file = join(store, "files", digest.slice(0, 2), digest.slice(2));
      const bytes = await optionalRead(file);
      if (bytes && sha384Integrity(bytes) === pin.integrity) return bytes;
    }
  }
}

export async function readPinnedDropIn(root, pin) {
  const cache = join(root, ".cache/released-cdn", pin.version, "auto.iife.js");
  const cached = await optionalRead(cache);
  if (cached) return cached;
  const built = await optionalRead(
    join(root, "packages/adapters/vanilla", pin.file),
  );
  if (built && sha384Integrity(built) === pin.integrity) return built;
  const virtual = join(root, "node_modules/.pnpm");
  for (const name of await readdir(virtual).catch(() => [])) {
    const prefix = `@opencookie-dev+vanilla@${pin.version}`;
    if (name !== prefix && !name.startsWith(prefix + "(")) continue;
    const bytes = await optionalRead(
      join(virtual, name, "node_modules", pin.package, pin.file),
    );
    if (bytes) return bytes;
  }
  return fromPnpmStore(root, pin);
}
