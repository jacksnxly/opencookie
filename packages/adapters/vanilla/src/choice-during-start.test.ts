import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type ConsentRecord,
  type OpenCookie,
  type PolicyPurposeDefinition,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";

import { mountOpenCookie } from "./index.js";

// A returning page announces its stored grant to the site's own ports. A
// refusal made before they answer is a decision like any other: other tabs
// hear it, what the vendor stored is deleted, and a page that already started
// the vendor reloads.

type Port = "broadcast" | "reconcile";

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function openTab(
  name: string,
  shared: Map<string, string>,
  port?: { readonly holds: Port; readonly until: Promise<void> },
  activationMs = 0,
  initialRecord?: ConsentRecord,
) {
  const started: (readonly string[])[] = [];
  const window = new Window({ url: "https://shop.example.test/" });
  Object.defineProperty(window, "BroadcastChannel", {
    configurable: true,
    value: globalThis.BroadcastChannel,
  });
  const reload = vi.fn();
  vi.spyOn(window.location, "reload").mockImplementation(reload);
  const purpose = (id: string, label: string): PolicyPurposeDefinition => ({
    dataCategoryIds: ["usage-event"],
    disclosure: `${label} disclosure.`,
    id,
    label,
    operationIds: ["aggregate-measurement"],
    providerIds: ["site-operator"],
    recipientIds: ["site-operator"],
    retentionIds: ["session"],
  });
  const policy = definePolicy({
    dataCategories: [{ id: "usage-event" }],
    operations: [{ id: "aggregate-measurement" }],
    providers: [{ id: "site-operator" }],
    purposes: [
      purpose("analytics", "Analytics"),
      purpose("advertising", "Ads"),
    ],
    recipients: [{ id: "site-operator" }],
    retentions: [{ id: "session" }],
  });
  if (!policy.ok) throw new Error("Test policy must be valid.");
  const resourcePolicy = defineResourcePolicy({
    policy: policy.policy,
    resources: [
      {
        access: "optional",
        id: "analytics-script",
        purposeIds: ["analytics"],
        serviceId: "measurement-service",
      },
      {
        access: "optional",
        id: "ads-script",
        purposeIds: ["advertising"],
        serviceId: "measurement-service",
      },
    ],
    services: [{ id: "measurement-service" }],
  });
  if (!resourcePolicy.ok) {
    throw new Error("Test resource policy must be valid.");
  }
  const store = createLocalStorageDecisionStore({
    key: "opencookie.consent",
    schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
    storage: {
      getItem: (key) => shared.get(key) ?? null,
      removeItem: (key) => {
        shared.delete(key);
      },
      setItem: (key, value) => {
        shared.set(key, value);
      },
    },
  });
  let sequence = 0;
  let tick = 0;
  const client = createOpenCookie({
    consentDurationMs: 86_400_000,
    ...(initialRecord ? { initialRecord } : {}),
    idGenerator: (kind) => `${kind}-${name}-${String((sequence += 1))}`,
    now: () => 1_700_000_000_000 + (tick += 10),
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: policy.policy,
      policyVersion: "policy-1",
    }),
    broadcast: (effect) =>
      port?.holds === "broadcast" && effect.runtime.permittedPurposeIds.length
        ? port.until
        : Promise.resolve(),
    reconcile: (effect) => {
      const permits = effect.runtime.permittedPurposeIds;
      if (permits.length === 0) return Promise.resolve();
      started.push(permits);
      return port?.holds === "reconcile" ? port.until : Promise.resolve();
    },
    resourcePolicy: resourcePolicy.resourcePolicy,
    store: {
      ...store,
      compareAndSet: async (expected, candidate) => {
        if (activationMs && expected?.pendingGrant && !candidate.pendingGrant) {
          await sleep(activationMs);
        }
        return store.compareAndSet(expected, candidate);
      },
    },
  });
  const mount = mountOpenCookie({
    client,
    document: window.document as unknown as Document,
    purposeStores: { analytics: ["local:vendor-id"] },
  });
  return { client, mount, reload, started, window };
}

const REFUSALS = {
  "Reject all": (client: OpenCookie) => client.rejectAll(),
  "a save that turns all off": (client: OpenCookie) =>
    client.savePreferences([]),
  "a withdrawal": (client: OpenCookie) => client.withdrawConsent(),
} as const;

describe("a refusal made before the site's ports answered the start", () => {
  it.each(
    Object.entries(REFUSALS).flatMap(([name, refuse]) =>
      (["broadcast", "reconcile"] as const).flatMap((holds) =>
        (["never", "late"] as const).map(
          (answers) => [name, holds, answers, refuse] as const,
        ),
      ),
    ),
  )(
    "%s reaches the other tab and clears the vendor's storage while %s answers %s",
    async (_name, holds, answers, refuse) => {
      const shared = new Map<string, string>();
      const other = openTab("other", shared);
      await other.mount.ready;
      await other.client.acceptAll();
      await sleep(20);
      other.reload.mockClear();

      const until =
        answers === "never" ? new Promise<void>(() => undefined) : sleep(150);
      const page = openTab("page", shared, { holds, until });
      page.window.localStorage.setItem("vendor-id", "1");
      await sleep(40);
      expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
        holds === "broadcast" ? [] : ["advertising", "analytics"],
      );

      await refuse(page.client);
      await page.mount.ready;
      await sleep(250);

      expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
      expect(page.window.localStorage.getItem("vendor-id")).toBeNull();
      expect(page.reload).toHaveBeenCalledTimes(holds === "reconcile" ? 1 : 0);
      expect(other.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
        [],
      );
      expect(other.reload).toHaveBeenCalledTimes(1);

      page.mount.destroy();
      other.mount.destroy();
      page.window.close();
      other.window.close();
    },
  );

  it("never starts the vendor when the grant was already being activated", async () => {
    const shared = new Map<string, string>();
    const earlier = openTab("earlier", shared);
    await earlier.mount.ready;
    await earlier.client.acceptAll();
    earlier.mount.destroy();
    earlier.window.close();

    const page = openTab("page", shared, undefined, 80);
    page.window.localStorage.setItem("vendor-id", "1");
    await sleep(30);
    expect(page.started).toEqual([]);

    await page.client.rejectAll();
    await page.mount.ready;
    await sleep(120);

    expect(page.started).toEqual([]);
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(page.window.localStorage.getItem("vendor-id")).toBeNull();

    page.mount.destroy();
    page.window.close();
  });

  it("lets a later withdrawal reload the page when the bar's Accept all repeated the stored choice during the start", async () => {
    const shared = new Map<string, string>();
    const earlier = openTab("earlier", shared);
    await earlier.mount.ready;
    await earlier.client.acceptAll();
    const record = earlier.client.getSnapshot().record;
    earlier.mount.destroy();
    earlier.window.close();

    let answer!: () => void;
    const until = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const holds = "broadcast" as const;
    const page = openTab("page", shared, { holds, until }, 0, record);
    const accept = () =>
      (page.window.document as unknown as Document).querySelector<HTMLElement>(
        '[data-oc-action="accept-all"]',
      );
    await vi.waitFor(() => {
      expect(accept()).not.toBeNull();
    }, 2_000);
    accept()?.click();
    await sleep(30);
    answer();
    await page.mount.ready;
    await vi.waitFor(() => {
      expect(page.started).toEqual([["advertising", "analytics"]]);
    });
    await sleep(30);
    expect(page.reload).not.toHaveBeenCalled();

    await page.client.withdrawConsent();
    await sleep(30);
    expect(page.reload).toHaveBeenCalledTimes(1);

    page.mount.destroy();
    page.window.close();
  });

  it("lets a later withdrawal reload the page after a save the client rejected during the start", async () => {
    const shared = new Map<string, string>();
    const earlier = openTab("earlier", shared);
    await earlier.mount.ready;
    await earlier.client.acceptAll();
    const record = earlier.client.getSnapshot().record;
    earlier.mount.destroy();
    earlier.window.close();

    let answer!: () => void;
    const until = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const holds = "broadcast" as const;
    const page = openTab("page", shared, { holds, until }, 0, record);
    await sleep(30);
    await page.client
      .savePreferences(["unknown-purpose"])
      .catch(() => undefined);
    await page.mount.ready;
    expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
    expect(page.started).toEqual([]);

    answer();
    await vi.waitFor(() => {
      expect(page.started).toEqual([["advertising", "analytics"]]);
    });
    await sleep(30);
    expect(page.reload).not.toHaveBeenCalled();

    await page.client.withdrawConsent();
    await sleep(30);
    expect(page.reload).toHaveBeenCalledTimes(1);

    page.mount.destroy();
    page.window.close();
  });
});
