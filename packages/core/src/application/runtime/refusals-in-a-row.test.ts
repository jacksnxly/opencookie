import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createOpenCookie,
  type ConsentRuntimeTransitionEffect,
  type DecisionStore,
  type OpenCookie,
  type PersistedConsentState,
} from "../../index.js";
import {
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
} from "../../domain/policy-catalogue/index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";
import { persistedConsentStatesEqual } from "./persisted-consent-record.js";

// A grant replaced by a refusal waits while that refusal prepares. Once the
// refusal has ended there is nothing to wait for, also when a later refusal
// that changes nothing hands its place back to it. A grant that waited for it
// all the same would ask again for ever, and the page would freeze.

type Choice = "accept" | "nothing" | "reject" | "save" | "withdraw";
type Port = "broadcast" | "reconcile";
type Effect = ConsentRuntimeTransitionEffect;

const choose: Record<Choice, (client: OpenCookie) => Promise<unknown>> = {
  accept: (client) => client.acceptAll(),
  nothing: (client) => client.savePreferences([]),
  reject: (client) => client.rejectAll(),
  save: (client) => client.savePreferences(["analytics"]),
  withdraw: (client) => client.withdrawConsent(),
};

function runtimePolicy() {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: [{ id: "analytics" }, { id: "personalization" }],
    }),
  );
  if (!catalogue.ok) throw new Error("Policy must be valid.");
  const resources = defineResourcePolicy({
    policy: catalogue.policy,
    resources: [
      {
        access: "optional",
        id: "analytics-script",
        purposeIds: ["analytics"],
        serviceId: "metrics",
      },
    ],
    services: [{ id: "metrics" }],
  });
  if (!resources.ok) throw new Error("Resource policy must be valid.");
  return {
    policySnapshot: createPolicySnapshot({
      catalogueRevision: "catalogue-1",
      policy: catalogue.policy,
      policyVersion: "policy-1",
    }),
    resourcePolicy: resources.resourcePolicy,
  };
}

function memoryStore() {
  let durable: PersistedConsentState | null = null;
  const equal = (expected: PersistedConsentState | null) =>
    durable === null || expected === null
      ? durable === expected
      : persistedConsentStatesEqual(durable, expected);
  const store: DecisionStore = {
    clear: () => {
      durable = null;
      return Promise.resolve();
    },
    clearIfCurrent: (expected) => {
      if (!equal(expected)) return Promise.resolve("conflict" as const);
      durable = null;
      return Promise.resolve("cleared" as const);
    },
    compareAndSet: (expected, candidate) => {
      if (!equal(expected)) {
        return Promise.resolve({ status: "conflict" as const });
      }
      durable = candidate;
      return Promise.resolve({ status: "written" as const });
    },
    read: () =>
      Promise.resolve(
        durable === null
          ? { status: "missing" as const }
          : { state: durable, status: "stored" as const },
      ),
  };
  return { store, stored: () => durable };
}

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, reject, resolve };
}

// A choice that asks again for ever never leaves the microtask queue, so no
// test timeout can end it. It waits for the same promise each time: after this
// many waits for one promise, the next one is never answered.
const MOST_WAITS = 1_000;
const then = Reflect.getOwnPropertyDescriptor(Promise.prototype, "then") ?? {};

beforeEach(() => {
  const original = then.value as (...handlers: unknown[]) => unknown;
  const waits = new WeakMap<object, number>();
  Reflect.defineProperty(Promise.prototype, "then", {
    ...then,
    value(this: object, ...handlers: unknown[]) {
      const count = (waits.get(this) ?? 0) + 1;
      waits.set(this, count);
      return count > MOST_WAITS
        ? new Promise(() => undefined)
        : Reflect.apply(original, this, handlers);
    },
  });
});

afterEach(() => {
  Reflect.defineProperty(Promise.prototype, "then", then);
});

describe.each([
  ["broadcast", "applies"],
  ["broadcast", "fails to apply"],
  ["reconcile", "applies"],
  ["reconcile", "fails to apply"],
] as const)(
  "two more refusals while %s %s the one that replaced a grant",
  (held: Port, does) => {
    describe.each(["accept", "save"] as const)("after %s", (grant) => {
      it.each([
        ["nothing", "reject", "nothing"],
        ["nothing", "nothing", "nothing"],
        ["nothing", "nothing", "reject"],
        ["reject", "reject", "nothing"],
        ["reject", "nothing", "reject"],
        ["withdraw", "reject", "nothing"],
        ["nothing", "withdraw", "nothing"],
      ] as const)(
        "all end: %s, then %s and %s",
        async (first, second, third) => {
          const release = deferred();
          const heard = deferred();
          const memory = memoryStore();
          let generated = 0;
          let failed = false;
          const heardLast: Partial<Record<Port, readonly string[]>> = {};
          const port = (name: Port) => async (effect: Effect) => {
            heardLast[name] = effect.runtime.permittedPurposeIds;
            if (name !== held) return;
            heard.resolve();
            await release.promise;
            if (does === "fails to apply" && !failed) {
              failed = true;
              throw new Error("The port is unavailable.");
            }
          };
          const client = createOpenCookie({
            broadcast: port("broadcast"),
            consentDurationMs: 86_400_000,
            idGenerator: (kind) => `${kind}-${String(++generated)}`,
            now: () => 1_000,
            reconcile: port("reconcile"),
            ...runtimePolicy(),
            store: memory.store,
          });
          await client.initialize();
          const choices = [choose[grant](client), choose[first](client)];
          // An acceptance withdrawn at once never goes out, so no port hears it.
          await Promise.race([heard.promise, Promise.allSettled(choices)]);
          choices.push(choose[second](client), choose[third](client));
          await new Promise((resolve) => setTimeout(resolve, 5));
          release.resolve();
          const ended = Promise.allSettled(choices).then(() => "all ended");
          const late = new Promise((resolve) => {
            setTimeout(() => {
              resolve("a choice never ends");
            }, 200);
          });
          await expect(Promise.race([ended, late])).resolves.toBe("all ended");
          expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
          expect(memory.stored()?.record?.decisions).toEqual({
            analytics: "denied",
            personalization: "denied",
          });
          expect(memory.stored()?.pendingGrant).toBeUndefined();
          expect(heardLast).toEqual({ broadcast: [], reconcile: [] });
          await client.refresh();
          await expect(client.acceptAll()).resolves.toMatchObject({
            outcome: "committed",
          });
        },
      );
    });
  },
);
