import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const RESERVED_HOSTNAME = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.opencookie\.test$/u;

/**
 * Creates a throwaway self-signed certificate for reserved `.opencookie.test`
 * hosts with the system's `openssl`: an EC P-256 key, valid for one day, whose
 * subjectAltName names every host. The key and certificate live only in the
 * returned object; the temporary directory openssl writes them to is removed
 * before this returns, and nothing is written to the repository.
 */
export async function createTestCertificate({ hostnames }) {
  if (
    !Array.isArray(hostnames) ||
    hostnames.length === 0 ||
    !hostnames.every(
      (hostname) =>
        typeof hostname === "string" && RESERVED_HOSTNAME.test(hostname),
    )
  ) {
    throw new TypeError(
      "Test certificate hostnames must be reserved .opencookie.test hosts.",
    );
  }
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "opencookie-e2e-tls-"),
  );
  try {
    const keyPath = path.join(directory, "key.pem");
    const certPath = path.join(directory, "cert.pem");
    try {
      await run("openssl", [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=OpenCookie E2E",
        "-addext",
        `subjectAltName=${hostnames.map((hostname) => `DNS:${hostname}`).join(",")}`,
        "-keyout",
        keyPath,
        "-out",
        certPath,
      ]);
    } catch (error) {
      throw new Error(
        "The HTTPS browser tests need openssl on PATH to create a throwaway certificate.",
        { cause: error },
      );
    }
    const [cert, key] = await Promise.all([
      readFile(certPath, "utf8"),
      readFile(keyPath, "utf8"),
    ]);
    return Object.freeze({ cert, key });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}
