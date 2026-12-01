import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type ConsentRuntimeDecisionResult,
  type PolicyDefinition,
} from "@opencookie-dev/core";
import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";

import { startAutoBootstrap } from "./auto-bootstrap.js";
import {
  bootstrapOpenCookie,
  createOpenCookieBrowserBinding,
  OPENCOOKIE_CHANGE_EVENT,
  type OpenCookieChangeDetail,
} from "./index.js";

// A purpose the visitor keeps stays announced while a new choice is stored.
// When storing or signalling that choice fails, the tab permits nothing until
// a choice is stored, and the client corrects the page through its reconcile
// port. The kept purpose is announced revoked then, on every entry point that
// creates the client, so no bridge keeps its vendor running.

const NOW = 1_700_000_000_000;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const TWO_PURPOSES: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "measure" }],
  providers: [{ id: "site-operator" }],
  purposes: ["advertising", "analytics"].map((id) => ({
    dataCategoryIds: ["usage-event"],
    disclosure: `Uses ${id}.`,
    id,
    operationIds: ["measure"],
    providerIds: ["site-operator"],
    recipientIds: ["site-operator"],
    retentionIds: ["thirteen-months"],
  })) as unknown as PolicyDefinition["purposes"],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "thirteen-months" }],
};

type WebStorage = Pick<Storage, "getItem" | "removeItem" | "setItem">;

const outcomeOf = (result: ConsentRuntimeDecisionResult) => ({
  codes:
    "diagnostics" in result
      ? (result.diagnostics ?? []).map(({ code }) => code)
      : [],
  outcome: result.outcome,
});

// Once armed, the first write stages the choice and the second activates it;
// that one and every later write throw.
function failingActivation(storage: WebStorage) {
  let armedWrites: number | undefined;
  return {
    arm: () => {
      armedWrites = 0;
    },
    storage: {
      getItem: (key: string) => storage.getItem(key),
      removeItem: (key: string) => {
        storage.removeItem(key);
      },
      setItem: (key: string, value: string) => {
        if (armedWrites !== undefined) {
          armedWrites += 1;
          if (armedWrites >= 2) throw new Error("Storage write unavailable.");
        }
        storage.setItem(key, value);
      },
    },
  };
}

function page() {
  const window = new Window({ url: "https://shop.example.test/" });
  window.document.body.innerHTML = "<main></main>";
  const document = window.document as unknown as Document;
  vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
  const events: OpenCookieChangeDetail[] = [];
  const listen = () => {
    document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
      events.push((event as CustomEvent<OpenCookieChangeDetail>).detail);
    });
  };
  const localStorage = (window as unknown as { localStorage: Storage })
    .localStorage;
  return { document, events, listen, localStorage, window };
}

describe("a kept purpose after a failed activation write", () => {
  it("is announced revoked through bootstrapOpenCookie", async () => {
    const { document, events, listen, localStorage, window } = page();
    const writes = failingActivation(localStorage);
    const started = bootstrapOpenCookie({
      document,
      policyDefinition: TWO_PURPOSES,
      storage: writes.storage,
    });
    await started.ready;
    await started.client.savePreferences(["analytics"]);
    await settle();
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    writes.arm();
    listen();

    const result = await started.client.acceptAll();
    await settle();

    expect(events).toEqual([
      { permitted: [], restored: false, revoked: ["analytics"] },
    ]);
    expect(outcomeOf(result)).toEqual({
      codes: ["grant-activation-unconfirmed"],
      outcome: "pending",
    });
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    started.destroy();
    window.close();
  });

  it("is announced revoked through createOpenCookieBrowserBinding", async () => {
    const { document, events, listen, window } = page();
    const policy = definePolicy(TWO_PURPOSES);
    if (!policy.ok) throw new Error("The test policy must be valid.");
    const resourcePolicy = defineResourcePolicy({
      policy: policy.policy,
      resources: [],
      services: [],
    });
    if (!resourcePolicy.ok) throw new Error("The resources must be valid.");
    let arm: (() => void) | undefined;
    const binding = createOpenCookieBrowserBinding({
      createClient: (ports) => {
        const writes = failingActivation(ports.storage);
        arm = writes.arm;
        return createOpenCookie({
          consentDurationMs: 86_400_000,
          idGenerator: ports.idGenerator,
          now: ports.now,
          policySnapshot: createPolicySnapshot({
            catalogueRevision: "catalogue-1",
            policy: policy.policy,
            policyVersion: "policy-1",
          }),
          reconcile: ports.reconcile,
          resourcePolicy: resourcePolicy.resourcePolicy,
          store: createLocalStorageDecisionStore({
            key: "opencookie.binding.test",
            schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
            storage: writes.storage,
          }),
        });
      },
      now: () => NOW,
    });
    const mounted = binding.mount({ document });
    await mounted.ready;
    await binding.client.savePreferences(["analytics"]);
    await settle();
    expect(binding.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    arm?.();
    listen();

    const result = await binding.client.acceptAll();
    await settle();

    expect(events).toEqual([
      { permitted: [], restored: false, revoked: ["analytics"] },
    ]);
    expect(outcomeOf(result)).toEqual({
      codes: ["grant-activation-unconfirmed"],
      outcome: "pending",
    });
    expect(binding.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    mounted.destroy();
    window.close();
  });

  // The drop-in's policy has one purpose, so a stored ["analytics"] followed
  // by acceptAll() is "unchanged" and starts no grant. A grant that keeps the
  // purpose starts only once the stored decision has expired: here the page's
  // clock moves past that expiry before the page refreshes, as after the
  // device slept.
  it("is announced revoked through the CDN drop-in", async () => {
    const { document, events, localStorage, window } = page();
    const writes = failingActivation(localStorage);
    let elapsed = 0;
    const beforeArming: OpenCookieChangeDetail[] = [];
    const hearBeforeArming = (event: Event) => {
      beforeArming.push((event as CustomEvent<OpenCookieChangeDetail>).detail);
    };
    document.addEventListener(OPENCOOKIE_CHANGE_EVENT, hearBeforeArming);
    const script = document.createElement("script");
    script.dataset["ocConsentDurationMs"] = "60000";
    document.head.append(script);
    const started = startAutoBootstrap(document, script, {
      now: () => NOW + elapsed,
      storage: writes.storage,
    });
    await started.ready;
    await settle();
    await started.client.acceptAll();
    await settle();
    // The premise: the accept-all decision is stored and still announced, so
    // the page has not refreshed it away before the clock moves.
    expect(beforeArming.at(-1)?.permitted).toEqual(["analytics"]);
    const stored = JSON.parse(
      localStorage.getItem("opencookie.consent") ?? "null",
    ) as { readonly record?: unknown } | null;
    expect(stored?.record).toMatchObject({
      decisions: { analytics: "granted" },
      method: "accept-all",
    });
    document.removeEventListener(OPENCOOKIE_CHANGE_EVENT, hearBeforeArming);
    elapsed = 61_000;
    writes.arm();
    const pendingAtDispatch: boolean[] = [];
    document.addEventListener(OPENCOOKIE_CHANGE_EVENT, (event) => {
      events.push((event as CustomEvent<OpenCookieChangeDetail>).detail);
      pendingAtDispatch.push(
        started.client.getSnapshot().pendingGrant !== undefined,
      );
    });

    const result = await started.client.acceptAll();
    await settle();

    expect(events).toEqual([
      { permitted: [], restored: false, revoked: ["analytics"] },
    ]);
    // The correction announces it while the grant is pending; a refresh of
    // the expired decision would announce it with no grant pending.
    expect(pendingAtDispatch).toEqual([true]);
    expect(outcomeOf(result)).toEqual({
      codes: ["grant-activation-unconfirmed"],
      outcome: "pending",
    });
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    started.destroy();
    window.close();
  });
});

describe("a kept purpose after a rejected broadcast", () => {
  it("is announced revoked through bootstrapOpenCookie", async () => {
    const { document, events, listen, window } = page();
    let armed = false;
    let rejected = false;
    const started = bootstrapOpenCookie({
      broadcast: () => {
        if (!armed || rejected) return Promise.resolve();
        rejected = true;
        return Promise.reject(new Error("Signal endpoint unavailable."));
      },
      document,
      policyDefinition: TWO_PURPOSES,
    });
    await started.ready;
    await started.client.savePreferences(["analytics"]);
    await settle();
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual([
      "analytics",
    ]);
    armed = true;
    listen();

    const result = await started.client.acceptAll();
    await settle();

    expect(events).toEqual([
      { permitted: [], restored: false, revoked: ["analytics"] },
    ]);
    expect(outcomeOf(result)).toEqual({
      codes: ["grant-signal-broadcast-failed"],
      outcome: "pending",
    });
    expect(started.client.getSnapshot().runtime.permittedPurposeIds).toEqual(
      [],
    );
    started.destroy();
    window.close();
  });
});
