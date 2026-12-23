import { describe, expect, it } from "vitest";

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

// A site's port can be slow to apply Accept all, for example because it loads
// a script first. A refusal made meanwhile is stored and announced at once, so
// the port applies the acceptance after the refusal. It then hears the refusal
// again: the last thing a port applies is the visitor's last choice.

type Port = "broadcast" | "reconcile";

const PORTS = ["broadcast", "reconcile"] as const;

const REFUSALS: Record<string, (client: OpenCookie) => Promise<unknown>> = {
  "reject all": (client) => client.rejectAll(),
  "save nothing": (client) => client.savePreferences([]),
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

/**
 * A page whose `slow` port applies the first acceptance it hears only once
 * `accept` settles, and whatever it hears after that at once, unless
 * `afterAcceptance` says that it fails or awaits a refresh.
 */
async function page(
  slow: Port,
  extra: { readonly receipt?: () => Promise<void> } = {},
) {
  const accept = deferred();
  const heard = deferred();
  const applied: Record<Port, string[]> = { broadcast: [], reconcile: [] };
  const told: Record<Port, string[]> = { broadcast: [], reconcile: [] };
  let released = false;
  let answers: "always" | "fails" | "refreshes" = "always";
  let time = 1_000;
  const port =
    (name: Port) =>
    async ({ runtime }: ConsentRuntimeTransitionEffect) => {
      const permits = runtime.permittedPurposeIds.join("+") || "nothing";
      const first = !told[name].some((entry) => entry !== "nothing");
      told[name].push(permits);
      if (name === slow && permits !== "nothing" && first) {
        heard.resolve();
        await accept.promise;
        released = true;
      } else if (name === slow && released && answers !== "always") {
        if (answers === "fails") throw new Error("The port is unavailable.");
        answers = "always";
        await client.refresh();
      }
      applied[name].push(permits);
    };
  const memory = memoryStore();
  let generated = 0;
  const client: OpenCookie = createOpenCookie({
    broadcast: port("broadcast"),
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${String(++generated)}`,
    now: () => time,
    reconcile: port("reconcile"),
    ...extra,
    ...runtimePolicy(),
    store: memory.store,
  });
  await client.initialize();
  return {
    accept,
    applied,
    client,
    afterAcceptance: (next: typeof answers) => {
      answers = next;
    },
    expire: () => {
      time = 90_000_000;
    },
    heard: heard.promise,
    memory,
    permits: () => client.getSnapshot().runtime.permittedPurposeIds,
    told,
  };
}

const idle = () => new Promise((resolve) => setTimeout(resolve, 10));

describe.each(PORTS)(
  "a refusal while %s still applies an acceptance",
  (slow) => {
    describe.each(Object.entries(REFUSALS))("%s", (_name, refuse) => {
      it("is the last thing the port applies", async () => {
        const { accept, applied, client, heard, memory, permits } =
          await page(slow);
        const accepted = client.acceptAll();
        await heard;
        await expect(refuse(client)).resolves.toMatchObject({
          outcome: "committed",
        });
        accept.resolve();
        await accepted;
        await idle();
        expect(applied[slow]).toContain("analytics+personalization");
        expect(applied[slow].at(-1)).toBe("nothing");
        expect(permits()).toEqual([]);
        expect(JSON.stringify(memory.stored())).not.toContain("granted");
        expect(memory.stored()).not.toHaveProperty("pendingGrant");
      });

      it("is heard again by a port that fails to apply the acceptance", async () => {
        const { accept, client, heard, told } = await page(slow);
        const accepted = client.acceptAll();
        await heard;
        await refuse(client);
        const before = told[slow].length;
        accept.reject(new Error("The script did not load."));
        await accepted;
        await idle();
        expect(told[slow].slice(before)).toEqual(["nothing"]);
      });

      it("reaches the port before the acceptance's receipt is answered", async () => {
        const { accept, applied, client, heard } = await page(slow, {
          receipt: () => new Promise(() => undefined),
        });
        void client.acceptAll();
        await heard;
        void refuse(client);
        await idle();
        accept.resolve();
        await idle();
        expect(applied[slow]).toContain("analytics+personalization");
        expect(applied[slow].at(-1)).toBe("nothing");
      });

      it("lets the port await a refresh once the decision has expired", async () => {
        const { accept, afterAcceptance, client, expire, heard, permits } =
          await page(slow);
        const accepted = client.acceptAll();
        await heard;
        await refuse(client);
        expire();
        afterAcceptance("refreshes");
        accept.resolve();
        await accepted;
        await expect(client.acceptAll()).resolves.toMatchObject({
          outcome: "committed",
        });
        expect(permits()).toEqual(["analytics", "personalization"]);
      });

      it("is tried again when the port fails to apply it", async () => {
        const { accept, afterAcceptance, applied, client, heard } =
          await page(slow);
        const accepted = client.acceptAll();
        await heard;
        await refuse(client);
        afterAcceptance("fails");
        accept.resolve();
        await accepted;
        await idle();
        expect(applied[slow].at(-1)).toBe("analytics+personalization");
        afterAcceptance("always");
        await client.refresh();
        await idle();
        expect(applied[slow].at(-1)).toBe("nothing");
      });

      it("gives way to an acceptance made after it", async () => {
        const { accept, applied, client, heard, permits } = await page(slow);
        const accepted = client.acceptAll();
        await heard;
        await refuse(client);
        const again = client.acceptAll();
        accept.resolve();
        await Promise.all([accepted, again]);
        await idle();
        expect(applied[slow].at(-1)).toBe("analytics+personalization");
        expect(permits()).toEqual(["analytics", "personalization"]);
      });
    });
  },
);

describe.each(PORTS)("a refusal after %s applied an acceptance", (slow) => {
  it.each(Object.entries(REFUSALS))(
    "is heard once: %s",
    async (_name, refuse) => {
      const { accept, client, told } = await page(slow);
      accept.resolve();
      await client.acceptAll();
      await idle();
      const before = told[slow].length;
      await refuse(client);
      await idle();
      expect(told[slow].slice(before)).toEqual(["nothing"]);
    },
  );
});

// The repeated refusal can itself be slow. An acceptance made meanwhile keeps
// its own order: broadcast, then the activated record, then reconcile.
describe.each(PORTS)("an acceptance while %s hears a refusal again", (slow) => {
  it.each(["repeat first", "acceptance first"] as const)(
    "is enforced only once it is stored, and nothing older after it: %s",
    async (order) => {
      const accept = deferred();
      const heard = deferred();
      const repeat = deferred();
      const repeated = deferred();
      const second = deferred();
      const memory = memoryStore();
      const wrong: string[] = [];
      const last: Record<Port, string> = { broadcast: "", reconcile: "" };
      let grants = 0;
      let generated = 0;
      let holding = false;
      let released = false;
      const port =
        (name: Port) =>
        async ({
          persistenceStatus,
          runtime,
        }: ConsentRuntimeTransitionEffect) => {
          const grant = runtime.permittedPurposeIds.length > 0;
          const permitted = client.getSnapshot().runtime.permittedPurposeIds;
          if (
            name === "reconcile" &&
            grant &&
            persistenceStatus !== "confirmed"
          ) {
            wrong.push("a grant that is not stored");
          }
          if (name === "reconcile" && !grant && permitted.length > 0) {
            wrong.push("a refusal the visitor replaced");
          }
          if (grant && name === slow) {
            grants += 1;
            if (grants === 1) {
              heard.resolve();
              await accept.promise;
              released = true;
            } else if (grants === 2) {
              await second.promise;
            }
          } else if (!grant && name === slow && released && !holding) {
            holding = true;
            repeated.resolve();
            await repeat.promise;
          }
          last[name] = grant ? "grant" : "refusal";
        };
      const client: OpenCookie = createOpenCookie({
        broadcast: port("broadcast"),
        consentDurationMs: 86_400_000,
        idGenerator: (kind) => `${kind}-${String(++generated)}`,
        now: () => 1_000,
        reconcile: port("reconcile"),
        ...runtimePolicy(),
        store: memory.store,
      });
      await client.initialize();
      const first = client.acceptAll();
      await heard.promise;
      await client.rejectAll();
      accept.resolve();
      await repeated.promise;
      const again = client.acceptAll();
      await idle();
      for (const gate of order === "repeat first"
        ? [repeat, second]
        : [second, repeat]) {
        gate.resolve();
        await idle();
      }
      await Promise.all([first, again]);
      await idle();
      expect(wrong).toEqual([]);
      expect(last).toEqual({ broadcast: "grant", reconcile: "grant" });
      expect(client.getSnapshot().runtime.permittedPurposeIds).toHaveLength(2);
    },
  );
});

// A port that failed is tried again by the next refresh. That retry waits for
// its turn behind the grant, so a port the grant calls cannot wait for it.
describe.each(["an acceptance", "a restored grant"] as const)(
  "a refusal repeated after %s, when broadcast fails and reconcile awaits a refresh",
  (from) => {
    it("settles, hears the refusal again and lets a later acceptance apply", async () => {
      const accept = deferred();
      const heard = deferred();
      const memory = memoryStore();
      const applied: Record<Port, string[]> = { broadcast: [], reconcile: [] };
      let phase: "before" | "held" | "fails" | "refreshes" | "after" = "before";
      let generated = 0;
      const port =
        (name: Port) =>
        async ({ runtime }: ConsentRuntimeTransitionEffect) => {
          const grant = runtime.permittedPurposeIds.length > 0;
          if (phase === "before" && grant && name === "broadcast") {
            phase = "held";
            heard.resolve();
            await accept.promise;
            phase = "fails";
          } else if (phase === "fails" && name === "broadcast") {
            phase = "refreshes";
            throw new Error("The port is unavailable.");
          } else if (phase === "refreshes" && name === "reconcile") {
            phase = "after";
            await client.refresh();
          }
          applied[name].push(grant ? "grant" : "refusal");
        };
      const start = (ports: Partial<Record<Port, ReturnType<typeof port>>>) =>
        createOpenCookie({
          ...ports,
          consentDurationMs: 86_400_000,
          idGenerator: (kind) => `${kind}-${String(++generated)}`,
          now: () => 1_000,
          ...runtimePolicy(),
          store: memory.store,
        });
      if (from === "a restored grant") {
        const earlier = start({});
        await earlier.initialize();
        await earlier.acceptAll();
      }
      const client: OpenCookie = start({
        broadcast: port("broadcast"),
        reconcile: port("reconcile"),
      });
      const started = client.initialize();
      if (from === "an acceptance") await started;
      const accepted =
        from === "an acceptance" ? client.acceptAll() : undefined;
      await heard.promise;
      await client.rejectAll();
      accept.resolve();
      await Promise.all([started, accepted]);
      await idle();
      expect(phase).toBe("after");
      expect(applied.broadcast.at(-1)).toBe("refusal");
      expect(applied.reconcile.at(-1)).toBe("refusal");
      await expect(client.acceptAll()).resolves.toMatchObject({
        outcome: "committed",
      });
    });
  },
);
