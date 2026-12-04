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

const KEY = "opencookie.cleanup.test";
const NOW = 1_700_000_000_000;

const settle = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 50));

function declare(
  document: Document,
  purpose = "analytics",
  prefix = "an",
): void {
  const script = document.createElement("script");
  script.type = "text/plain";
  script.dataset["ocCategory"] = purpose;
  script.dataset["ocResource"] = `${purpose}-script`;
  script.dataset["ocStores"] = `local:${prefix}_*`;
  // It waits for a press, so it never runs here and revoking it reloads nothing.
  script.dataset["ocStart"] = "interaction";
  script.textContent = `globalThis.__cleanup_${purpose} = true`;
  document.body.append(script);
}

function openTab(
  name: string,
  shared: Map<string, string>,
  channel = true,
  purposes: readonly string[] = ["analytics"],
) {
  const window = new Window({ url: "https://shop.example.test/" });
  if (channel) {
    Object.defineProperty(window, "BroadcastChannel", {
      configurable: true,
      value: globalThis.BroadcastChannel,
    });
  }
  const reload = vi.fn();
  vi.spyOn(window.location, "reload").mockImplementation(reload);
  const document = window.document as unknown as Document;
  // The decision key is one store every tab shares; other keys stay per tab.
  const own = window.localStorage;
  const getItem = own.getItem.bind(own);
  const setItem = own.setItem.bind(own);
  const removeItem = own.removeItem.bind(own);
  vi.spyOn(own, "getItem").mockImplementation((key) =>
    key === KEY ? (shared.get(key) ?? null) : getItem(key),
  );
  vi.spyOn(own, "setItem").mockImplementation((key, value) => {
    if (key === KEY) shared.set(key, value);
    else setItem(key, value);
  });
  const enforcement = { failing: false };
  vi.spyOn(own, "removeItem").mockImplementation((key) => {
    if (key === KEY) shared.delete(key);
    else if (enforcement.failing && key.startsWith("an_")) {
      throw new Error("storage removal failed");
    } else removeItem(key);
  });
  declare(document);
  if (purposes.includes("marketing")) declare(document, "marketing", "mk");
  const holds: { broadcast?: Promise<void> } = {};
  const cleanup: { failure?: Error } = {};
  const errors: unknown[] = [];
  const policy = definePolicy({
    dataCategories: [{ id: "usage-event" }],
    operations: [{ id: "aggregate-measurement" }],
    providers: [{ id: "site-operator" }],
    purposes: purposes.map((id) => ({
      dataCategoryIds: ["usage-event"],
      disclosure: "Understand aggregate site usage.",
      id,
      label: id,
      operationIds: ["aggregate-measurement"],
      providerIds: ["site-operator"],
      recipientIds: ["site-operator"],
      retentionIds: ["session"],
    })),
    recipients: [{ id: "site-operator" }],
    retentions: [{ id: "session" }],
  });
  if (!policy.ok) throw new Error("Test policy must be valid.");
  const resourcePolicy = defineResourcePolicy({
    policy: policy.policy,
    resources: purposes.map((id) => ({
      access: "optional" as const,
      id: `${id}-script`,
      purposeIds: [id],
      serviceId: "measurement-service",
    })),
    services: [{ id: "measurement-service" }],
  });
  if (!resourcePolicy.ok) throw new Error("Test resource policy invalid.");
  let client: OpenCookie | undefined;
  const binding = createOpenCookieBrowserBinding({
    createClient: (ports) => {
      client = createOpenCookie({
        broadcast: () => holds.broadcast ?? Promise.resolve(),
        consentDurationMs: 86_400_000,
        idGenerator: (kind) => `${kind}-${name}-${ports.idGenerator(kind)}`,
        now: ports.now,
        policySnapshot: createPolicySnapshot({
          catalogueRevision: "catalogue-1",
          policy: policy.policy,
          policyVersion: "policy-1",
        }),
        reconcile: (effect) =>
          cleanup.failure === undefined
            ? ports.reconcile(effect)
            : Promise.reject(cleanup.failure),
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
  return {
    binding,
    cleanup,
    client,
    document,
    enforcement,
    errors,
    holds,
    reload,
    window,
  };
}

// Another tab narrows what this tab allowed, and this tab's cleanup of what
// was revoked fails. The adoption does not wait for its ports, so the runtime
// still has to end the tab as a rejected adoption did before: it reports the
// error and reloads. A cleanup that works reloads nothing.
afterEach(() => {
  vi.restoreAllMocks();
});

type Failure = "enforcement" | "none" | "site reconcile";

async function narrowed(channel: boolean, failure: Failure) {
  const shared = new Map<string, string>();
  const page = openTab("page", shared, channel);
  const pageMount = page.binding.mount({
    document: page.document,
    onError: (error) => page.errors.push(error),
  });
  await pageMount.ready;
  const other = openTab("other", shared, channel);
  const otherMount = other.binding.mount({ document: other.document });
  await otherMount.ready;
  await other.client.savePreferences(["analytics"]);
  if (!channel) {
    page.window.dispatchEvent(new page.window.Event("storage"));
  }
  await vi.waitFor(
    () => {
      expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
        "analytics",
      ]);
    },
    { interval: 50, timeout: 3_000 },
  );
  await settle();
  expect(page.reload).not.toHaveBeenCalled();
  page.window.localStorage.setItem("an_1", "vendor-id");
  if (failure === "enforcement") page.enforcement.failing = true;
  if (failure === "site reconcile") {
    page.cleanup.failure = new Error("the site's reconcile failed");
  }
  await other.client.rejectAll();
  if (!channel) {
    page.window.dispatchEvent(new page.window.Event("storage"));
  }
  await vi.waitFor(
    () => {
      expect(page.client.getSnapshot().record?.method).toBe("reject-all");
    },
    { interval: 50, timeout: 3_000 },
  );
  await new Promise((resolve) => setTimeout(resolve, 900));
  return {
    close: () => {
      pageMount.destroy();
      otherMount.destroy();
      page.window.close();
      other.window.close();
    },
    page,
  };
}

describe("adopting another tab's narrowing whose cleanup fails", () => {
  it.each([
    ["the announce path", true],
    ["the stored-decision poll", false],
  ] as const)(
    "reports the error and reloads through %s",
    async (_name, channel) => {
      const { close, page } = await narrowed(channel, "enforcement");

      expect(page.errors.length).toBeGreaterThan(0);
      expect(String(page.errors[0])).toContain("could not enforce");
      expect(page.reload).toHaveBeenCalled();
      close();
    },
  );

  it.each([
    ["the announce path", true],
    ["the stored-decision poll", false],
  ] as const)(
    "reloads nothing when the cleanup works through %s",
    async (_name, channel) => {
      const { close, page } = await narrowed(channel, "none");

      expect(page.errors).toEqual([]);
      expect(page.reload).not.toHaveBeenCalled();
      expect(page.window.localStorage.getItem("an_1")).toBeNull();
      close();
    },
  );

  it("keeps a failure of the site's own reconcile for refresh: nothing is reported and nothing reloads", async () => {
    const { close, page } = await narrowed(true, "site reconcile");

    expect(page.errors).toEqual([]);
    expect(page.reload).not.toHaveBeenCalled();
    close();
  });
});

describe("enforcing after an adopted grant's broadcast settles", () => {
  it.each([
    ["reports once and reloads once when the enforcement fails", true],
    ["reports nothing and reloads nothing when the enforcement works", false],
  ] as const)("%s", async (_name, failing) => {
    const shared = new Map<string, string>();
    const both = ["analytics", "marketing"] as const;
    const page = openTab("page", shared, true, both);
    const pageMount = page.binding.mount({
      document: page.document,
      onError: (error) => page.errors.push(error),
    });
    await pageMount.ready;
    const other = openTab("other", shared, true, both);
    const otherMount = other.binding.mount({ document: other.document });
    await otherMount.ready;
    await other.client.savePreferences(["analytics"]);
    await vi.waitFor(
      () => {
        expect(page.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
          "analytics",
        ]);
      },
      { interval: 50, timeout: 3_000 },
    );
    await settle();
    page.window.localStorage.setItem("an_1", "vendor-id");
    page.enforcement.failing = failing;
    const held: { release: () => void } = { release: () => undefined };
    page.holds.broadcast = new Promise<void>((resolve) => {
      held.release = resolve;
    });
    // Opens marketing and revokes analytics: the grant waits for its broadcast.
    await other.client.savePreferences(["marketing"]);
    await vi.waitFor(
      () => {
        expect(page.client.getSnapshot().pendingGrant?.phase).toBe("broadcast");
      },
      { interval: 50, timeout: 3_000 },
    );
    await settle();
    expect(page.reload).not.toHaveBeenCalled();

    held.release();
    await new Promise((resolve) => setTimeout(resolve, 900));

    expect(page.errors).toHaveLength(failing ? 1 : 0);
    expect(page.reload).toHaveBeenCalledTimes(failing ? 1 : 0);
    pageMount.destroy();
    otherMount.destroy();
    page.window.close();
    other.window.close();
  });
});
