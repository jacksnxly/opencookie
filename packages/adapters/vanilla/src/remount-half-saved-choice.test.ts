import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type OpenCookie,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createOpenCookieBrowserBinding } from "./index.js";

// A choice whose save was never confirmed (the visitor accepted, the grant was
// staged in the store, and the page was left before it was committed) is
// taken over by the next page load's start: the grant completes, and a new
// choice saves over it. A binding destroyed before its client's first read and
// mounted again a turn later takes it over the same way. So it does with a
// stored record from a policy version the client has no history for, which a
// start holds so that a new choice saves over it.

const KEY = "opencookie.remount.test";
const NOW = 1_700_000_000_000;

const settleDom = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};
// A turn later: settled, and at least one more macrotask.
const aTurnLater = async (): Promise<void> => {
  await settleDom();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

function declaration(document: Document): HTMLScriptElement {
  const script = document.createElement("script");
  script.type = "text/plain";
  script.dataset["ocCategory"] = "analytics";
  script.dataset["ocResource"] = "analytics-script";
  script.textContent = "globalThis.__openCookieHalfSavedTest = true";
  return script;
}

function page() {
  const window = new Window({ url: "https://shop.example.test/" });
  const document = window.document as unknown as Document;
  document.body.append(declaration(document));
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  return { document, window };
}

function createBinding(
  options: {
    readonly broadcast?: () => Promise<void>;
    readonly policyVersion?: string;
  } = {},
) {
  const policy = definePolicy({
    dataCategories: [{ id: "usage-event" }],
    operations: [{ id: "aggregate-measurement" }],
    providers: [{ id: "site-operator" }],
    purposes: [
      {
        dataCategoryIds: ["usage-event"],
        disclosure: "Understand aggregate site usage.",
        id: "analytics",
        label: "Analytics",
        operationIds: ["aggregate-measurement"],
        providerIds: ["site-operator"],
        recipientIds: ["site-operator"],
        retentionIds: ["session"],
      },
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
    ],
    services: [{ id: "measurement-service" }],
  });
  if (!resourcePolicy.ok) throw new Error("Test resource policy invalid.");
  let client: OpenCookie | undefined;
  const binding = createOpenCookieBrowserBinding({
    createClient: (ports) => {
      client = createOpenCookie({
        ...(options.broadcast === undefined
          ? {}
          : { broadcast: options.broadcast }),
        consentDurationMs: 86_400_000,
        idGenerator: ports.idGenerator,
        now: ports.now,
        policySnapshot: createPolicySnapshot({
          catalogueRevision: "catalogue-1",
          policy: policy.policy,
          policyVersion: options.policyVersion ?? "policy-1",
        }),
        reconcile: ports.reconcile,
        resourcePolicy: resourcePolicy.resourcePolicy,
        store: createLocalStorageDecisionStore({
          key: KEY,
          schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
          storage: ports.storage,
        }),
      });
      return client;
    },
    now: () => NOW,
  });
  if (client === undefined) throw new Error("Client factory was not invoked.");
  return { binding, client };
}

/**
 * An earlier page load: the visitor accepts, the site's broadcast never
 * settles, and the page is left with the grant staged. Returns what it left
 * in storage.
 */
async function halfSavedAccept(): Promise<string> {
  const earlier = page();
  const fixture = createBinding({
    broadcast: () => new Promise<void>(() => undefined),
  });
  const mounted = fixture.binding.mount({ document: earlier.document });
  await mounted.ready;
  void fixture.client.acceptAll();
  await aTurnLater();
  const stored = earlier.window.localStorage.getItem(KEY);
  if (stored === null || !stored.includes("pendingGrant")) {
    throw new Error("The earlier page load must leave a staged grant.");
  }
  earlier.window.close();
  return stored;
}

/** An earlier page load that stored a refusal under another policy version. */
async function refusalUnder(policyVersion: string): Promise<string> {
  const earlier = page();
  const fixture = createBinding({ policyVersion });
  const mounted = fixture.binding.mount({ document: earlier.document });
  await mounted.ready;
  await fixture.client.rejectAll();
  const stored = earlier.window.localStorage.getItem(KEY);
  if (stored === null) throw new Error("The earlier page must store it.");
  mounted.destroy();
  earlier.window.close();
  return stored;
}

/** The next page load, with what the earlier one left in storage. */
function nextLoad(stored: string) {
  const next = page();
  next.window.localStorage.setItem(KEY, stored);
  return next;
}

/** Mount, destroy in the same turn, then mount again a turn later. */
async function earlyDestroyThenRemount(
  fixture: ReturnType<typeof createBinding>,
  document: Document,
) {
  const early = fixture.binding.mount({ document });
  early.destroy();
  void early.ready.catch(() => undefined);
  await aTurnLater();
  const again = fixture.binding.mount({ document });
  await again.ready;
  await settleDom();
  await aTurnLater();
  return again;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a half-saved accept left by an earlier page load", () => {
  it("is taken over by a single mount: the grant completes and its script starts once", async () => {
    const { document, window } = nextLoad(await halfSavedAccept());
    const fixture = createBinding();
    const mounted = fixture.binding.mount({ document });
    await mounted.ready;
    await settleDom();
    await aTurnLater();

    const snapshot = fixture.client.getSnapshot();
    expect(snapshot.record?.method).toBe("accept-all");
    expect(snapshot.lastPersistenceStatus).toBe("confirmed");
    expect(snapshot.runtime.permittedPurposeIds).toEqual(["analytics"]);
    expect(document.querySelector(".oc-bar")).toBeNull();
    expect(
      document.querySelectorAll("script[data-oc-active-resource]"),
    ).toHaveLength(1);
    mounted.destroy();
    window.close();
  });

  it("is taken over the same way after an early destroy and a remount a turn later", async () => {
    const { document, window } = nextLoad(await halfSavedAccept());
    const fixture = createBinding();
    const again = await earlyDestroyThenRemount(fixture, document);

    const snapshot = fixture.client.getSnapshot();
    expect(snapshot.readiness).toBe("ready");
    expect(snapshot.record?.method).toBe("accept-all");
    expect(snapshot.lastPersistenceStatus).toBe("confirmed");
    expect(snapshot.pendingGrant).toBeUndefined();
    expect(snapshot.runtime.permittedPurposeIds).toEqual(["analytics"]);
    expect(document.querySelector(".oc-bar")).toBeNull();
    expect(
      document.querySelectorAll("script[data-oc-active-resource]"),
    ).toHaveLength(1);
    expect(window.localStorage.getItem(KEY)).not.toContain("pendingGrant");
    again.destroy();
    window.close();
  });

  it("saves a refusal made after that remount, and the next page load keeps it", async () => {
    const second = nextLoad(await halfSavedAccept());
    const fixture = createBinding();
    const again = await earlyDestroyThenRemount(fixture, second.document);
    await fixture.client.rejectAll();
    await settleDom();

    const snapshot = fixture.client.getSnapshot();
    expect(snapshot.lastPersistenceStatus).toBe("confirmed");
    expect(snapshot.record?.method).toBe("reject-all");
    expect(snapshot.runtime.permittedPurposeIds).toEqual([]);
    const stored = second.window.localStorage.getItem(KEY) ?? "";
    expect(stored).toContain("reject-all");
    expect(stored).not.toContain("pendingGrant");
    again.destroy();
    second.window.close();

    const third = nextLoad(stored);
    const next = createBinding();
    const mounted = next.binding.mount({ document: third.document });
    await mounted.ready;
    await settleDom();
    await aTurnLater();
    const read = next.client.getSnapshot();
    expect(read.record?.method).toBe("reject-all");
    expect(read.runtime.permittedPurposeIds).toEqual([]);
    expect(
      third.document.querySelectorAll("script[data-oc-active-resource]"),
    ).toHaveLength(0);
    mounted.destroy();
    third.window.close();
  });

  it("starts the grant's script only after its broadcast, when the remount takes it over", async () => {
    const { document, window } = nextLoad(await halfSavedAccept());
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fixture = createBinding({ broadcast: () => held });
    const again = await earlyDestroyThenRemount(fixture, document);

    expect(fixture.client.getSnapshot().pendingGrant?.phase).toBe("broadcast");
    expect(fixture.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    expect(
      document.querySelectorAll("script[data-oc-active-resource]"),
    ).toHaveLength(0);

    release();
    await settleDom();
    await aTurnLater();
    expect(fixture.client.getSnapshot().lastPersistenceStatus).toBe(
      "confirmed",
    );
    expect(
      document.querySelectorAll("script[data-oc-active-resource]"),
    ).toHaveLength(1);
    again.destroy();
    window.close();
  });
});

describe("a refusal stored under a policy version the client has no history for", () => {
  it("is held by a single mount, which saves a new choice over it", async () => {
    const { document, window } = nextLoad(await refusalUnder("policy-0"));
    const fixture = createBinding();
    const mounted = fixture.binding.mount({ document });
    await mounted.ready;
    await settleDom();
    await fixture.client.acceptAll();
    await settleDom();

    const snapshot = fixture.client.getSnapshot();
    expect(snapshot.lastPersistenceStatus).toBe("confirmed");
    expect(snapshot.record?.method).toBe("accept-all");
    expect(window.localStorage.getItem(KEY)).toContain("accept-all");
    mounted.destroy();
    window.close();
  });

  it("is held the same way after an early destroy and a remount a turn later, and a new choice saves over it", async () => {
    const { document, window } = nextLoad(await refusalUnder("policy-0"));
    const fixture = createBinding();
    const again = await earlyDestroyThenRemount(fixture, document);

    const held = fixture.client.getSnapshot();
    expect(held.readiness).toBe("ready");
    expect(held.record?.method).toBe("reject-all");
    await fixture.client.acceptAll();
    await settleDom();

    const snapshot = fixture.client.getSnapshot();
    expect(snapshot.lastPersistenceStatus).toBe("confirmed");
    expect(snapshot.pendingGrant).toBeUndefined();
    expect(snapshot.record?.method).toBe("accept-all");
    expect(window.localStorage.getItem(KEY)).toContain("accept-all");
    again.destroy();
    window.close();
  });
});

describe("a choice made in the early mount's own turn", () => {
  it("keeps the remount from taking over the half-saved accept: nothing is permitted or started", async () => {
    const { document, window } = nextLoad(await halfSavedAccept());
    const fixture = createBinding();
    const early = fixture.binding.mount({ document });
    const refusal = fixture.client.rejectAll().then(
      () => "settled",
      () => "threw",
    );
    early.destroy();
    void early.ready.catch(() => undefined);
    await refusal;
    await aTurnLater();
    const again = fixture.binding.mount({ document });
    await again.ready.catch(() => undefined);
    await settleDom();
    await aTurnLater();

    const snapshot = fixture.client.getSnapshot();
    expect(snapshot.record?.method).not.toBe("accept-all");
    expect(snapshot.pendingGrant).toBeUndefined();
    expect(snapshot.runtime.permittedPurposeIds).toEqual([]);
    expect(
      document.querySelectorAll("script[data-oc-active-resource]"),
    ).toHaveLength(0);
    expect(window.localStorage.getItem(KEY)).toContain("pendingGrant");
    again.destroy();
    window.close();
  });
});
