import { describe, expect, it } from "vitest";

import type {
  PersistedConsentState,
  PersistedDecisionRecord,
} from "../../application.js";
import {
  createCookieDecisionStore,
  createLocalStorageDecisionStore,
} from "../../infrastructure.js";

const record: PersistedDecisionRecord = {
  catalogueDigest: "catalogue-1",
  decidedAt: 1_000,
  decisionSurfaceDigest: "surface-1",
  decisions: { analytics: "granted" },
  expiresAt: 2_000,
  method: "accept-all",
  policyVersion: "policy-1",
  recordId: "record-1",
  revision: 1,
};
const state: PersistedConsentState = { record };
const KEY = "oc-consent";

function cookieStore(read: () => string, write: (cookie: string) => void) {
  return createCookieDecisionStore({
    hostname: "localhost",
    jar: { read, write },
    key: KEY,
    schemaVersion: 1,
  });
}

describe("the checks both browser stores share", () => {
  it("fails a clear that left the cookie in place", async () => {
    const store = cookieStore(
      () => `${KEY}=kept`,
      () => undefined,
    );

    await expect(store.clear()).rejects.toThrow("clear was not confirmed");
  });

  it("fails a clear that left the storage entry in place", async () => {
    const store = createLocalStorageDecisionStore({
      key: KEY,
      schemaVersion: 1,
      storage: {
        getItem: () => "kept",
        removeItem: () => undefined,
        setItem: () => undefined,
      },
    });

    await expect(store.clear()).rejects.toThrow("clear was not confirmed");
  });

  it("reports a readback that throws after the write as not confirmed", async () => {
    let written = false;
    const store = cookieStore(
      () => {
        if (written) throw new Error("cookie read failed");
        return "";
      },
      () => {
        written = true;
      },
    );

    await expect(store.compareAndSet(null, state)).resolves.toEqual({
      status: "readback-mismatch",
    });
    expect(written).toBe(true);
  });

  it("does not take a duplicated cookie for a confirmed write", async () => {
    let header = "";
    const store = cookieStore(
      () => header,
      (cookie) => {
        const pair = cookie.split(";")[0] ?? "";
        header = `${pair}; ${pair}`;
      },
    );

    await expect(store.compareAndSet(null, state)).resolves.toEqual({
      status: "readback-mismatch",
    });
    expect(header).not.toBe("");
  });
});
