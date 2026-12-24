import type { OpenCookie, OpenCookieSnapshot } from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { mountOpenCookie } from "./index.js";

// The settle of a late read after a failed start. With the real kernel a
// refusal made while the resumed grant is pending is posted before the grant
// ends, so only a stub client can publish the order these cases pin: a
// snapshot whose loaded grant is gone and whose record is a new decision.

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

interface Shape {
  readonly activation: "active" | "not-applicable";
  readonly pending: boolean;
  readonly recordId?: string;
  readonly status?: "confirmed" | "pending";
}

function snapshot(shape: Shape): OpenCookieSnapshot {
  return {
    diagnostics: [],
    grantActivation: shape.activation,
    ...(shape.status === undefined
      ? {}
      : { lastPersistenceStatus: shape.status }),
    ...(shape.pending
      ? {
          pendingGrant: {
            grantedPurposeIds: ["analytics"],
            phase: "broadcast",
            transitionId: "t-loaded",
          },
        }
      : {}),
    policySnapshot: {
      policy: {
        categories: [],
        presentationRootCategoryIds: [],
        purposes: [
          {
            dependsOn: [],
            disclosure: "Analytics disclosure.",
            id: "analytics",
            label: "Analytics",
          },
        ],
      },
    },
    preferencesOpen: false,
    readiness: "ready",
    ...(shape.recordId === undefined
      ? {}
      : {
          record: {
            recordId: shape.recordId,
            decisions: [{ purposeId: "analytics", value: "denied" }],
            revision: 1,
          },
        }),
    runtime: {
      accessConsent: {
        decisions: [{ decision: "denied", purposeId: "analytics" }],
        status: "active",
      },
      accessPolicy: {
        purposes: [{ dependsOn: [], id: "analytics" }],
        resources: [],
        valid: true,
      },
      consentEvaluation: { issues: [], prompt: false, status: "active" },
      effectiveAccess: { resources: [] },
      permittedPurposeIds: [],
      restrictedPurposeIds: [],
    },
  } as unknown as OpenCookieSnapshot;
}

/** Mounts over a client whose start rejects, then publishes `sequence`. */
async function run(sequence: readonly Shape[]) {
  const window = new Window({ url: "https://app.example.test/" });
  window.document.body.innerHTML = "<main></main>";
  const document = window.document as unknown as Document;
  const reload = vi
    .spyOn(window.location, "reload")
    .mockImplementation(() => undefined);
  const posts: string[] = [];
  const RealChannel = globalThis.BroadcastChannel;
  Object.defineProperty(window, "BroadcastChannel", {
    configurable: true,
    value: class extends RealChannel {
      override postMessage(message: string): void {
        posts.push(message);
        super.postMessage(message);
      }
    },
  });
  const listeners = new Set<() => void>();
  let current = snapshot({ activation: "not-applicable", pending: false });
  const unchanged = () =>
    Promise.resolve({ outcome: "unchanged" as const } as never);
  const client: OpenCookie = {
    acceptAll: unchanged,
    closePreferences: () => undefined,
    getServerSnapshot: () => current,
    getSnapshot: () => current,
    initialize: () => Promise.reject(new Error("The store is offline.")),
    openPreferences: () => undefined,
    refresh: () => Promise.resolve(current),
    rejectAll: unchanged,
    retryPendingGrant: unchanged,
    savePreferences: unchanged,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    withdrawConsent: unchanged,
  };
  const mounted = mountOpenCookie({
    client,
    document,
    onError: () => undefined,
  });
  await expect(mounted.ready).rejects.toThrow();
  await settle();
  // The first snapshot after the failure is the late read's: ready, with the
  // loaded grant still pending. The next is the settle.
  for (const shape of sequence) {
    current = snapshot(shape);
    for (const listener of listeners) listener();
  }
  await settle();
  mounted.destroy();
  window.close();
  return { posts, reload };
}

afterEach(() => {
  vi.restoreAllMocks();
});

const LOADED: Shape = { activation: "not-applicable", pending: true };

describe("the settle of a late read that resumed a pending grant", () => {
  it("posts nothing and reloads nothing when the grant activated", async () => {
    const { posts, reload } = await run([
      LOADED,
      {
        activation: "active",
        pending: false,
        recordId: "record-new",
        status: "confirmed",
      },
    ]);

    expect(posts).toEqual([]);
    expect(reload).not.toHaveBeenCalled();
  });

  it("posts a new confirmed refusal that is not an activation, once", async () => {
    const { posts } = await run([
      LOADED,
      {
        activation: "not-applicable",
        pending: false,
        recordId: "record-new",
        status: "confirmed",
      },
    ]);

    expect(posts).toEqual(["record-new:1:denied"]);
  });
});
