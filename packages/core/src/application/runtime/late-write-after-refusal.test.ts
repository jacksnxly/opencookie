import { describe, expect, it } from "vitest";

import {
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type OpenCookieOptions,
  type PersistedConsentState,
} from "../../index.js";
import { completeTestPolicyDefinition } from "../../testing/policy-test-fixtures.test-helper.js";
import { persistedConsentStatesEqual } from "./persisted-consent-record.js";

// A site's own store can answer slowly. An acceptance whose write is still
// under way when a refusal fails must not end up stored after it.

function site(region: string, optOutPurposeIds = ["analytics"]) {
  const catalogue = definePolicy(
    completeTestPolicyDefinition({
      purposes: [{ id: "analytics" }, { id: "marketing" }],
    }),
  );
  if (!catalogue.ok) throw new Error("Policy must be valid.");
  const { policy } = catalogue;
  const defined = defineResourcePolicy({
    policy,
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
  if (!defined.ok) throw new Error("Resource policy must be valid.");
  const { resourcePolicy } = defined;
  const disk: {
    answers: (() => void)[] | undefined;
    asked: (() => void)[] | undefined;
    clearFails: boolean;
    clears: number;
    early: boolean;
    full: boolean;
    held: (() => void)[] | undefined;
    lost: boolean;
    misreads: number;
    mute: boolean;
    state: PersistedConsentState | null;
    turns: number | undefined;
  } = {
    answers: undefined,
    asked: undefined,
    clearFails: false,
    clears: 0,
    early: false,
    full: false,
    held: undefined,
    lost: false,
    misreads: 0,
    mute: false,
    state: null,
    turns: undefined,
  };
  const wait = async (turns: number) => {
    if (disk.turns === undefined) return;
    for (let turn = 0; turn < turns; turn += 1) {
      await pause();
    }
  };
  const holds = (expected: PersistedConsentState | null) =>
    expected === null || disk.state === null
      ? expected === disk.state
      : persistedConsentStatesEqual(expected, disk.state);
  const store: OpenCookieOptions["store"] = {
    clear: () => {
      disk.state = null;
      return Promise.resolve();
    },
    clearIfCurrent: async (expected) => {
      disk.clears += 1;
      if (disk.clearFails) throw new Error("no answer");
      await wait(disk.turns ?? 0);
      const found = disk.state;
      const cleared = holds(expected);
      if (cleared) disk.state = null;
      const { answers } = disk;
      if (answers) {
        await new Promise<void>((resolve) => answers.push(resolve));
      }
      if (cleared) return "cleared";
      return found === null ? "readback-mismatch" : "conflict";
    },
    compareAndSet: async (expected, candidate) => {
      if (candidate.pendingGrant) {
        const { held } = disk;
        if (held) await new Promise<void>((resolve) => held.push(resolve));
        if (held && disk.lost) throw new Error("no answer");
      } else if (disk.full) {
        await wait(4);
        throw new Error("quota exceeded");
      }
      await wait(2);
      if (!holds(expected)) {
        return {
          status: disk.state === null ? "readback-mismatch" : "conflict",
        };
      }
      disk.state = candidate;
      if (disk.mute && !candidate.pendingGrant) throw new Error("no answer");
      return { status: "written" };
    },
    read: async () => {
      const { asked, early, state } = disk;
      if (asked) await new Promise<void>((resolve) => asked.push(resolve));
      if (disk.misreads && !early) {
        disk.misreads -= 1;
        throw new Error("no answer");
      }
      await wait(2);
      // An early answer is what the store held when it was asked.
      const found = early ? state : disk.state;
      return found === null
        ? { status: "missing" }
        : { state: structuredClone(found), status: "stored" };
    },
  };
  let generated = 0;
  const load = async (from = region) => {
    const client = createOpenCookie({
      broadcast: () => Promise.resolve(),
      consentDurationMs: 86_400_000,
      idGenerator: (kind) => `${kind}-${String(++generated)}`,
      now: () => 1_700_000_000_000 + generated,
      policySnapshot: createPolicySnapshot({
        catalogueRevision: "catalogue-1",
        policy,
        policyVersion: "policy-1",
      }),
      reconcile: () => Promise.resolve(),
      regionProfile: { optOutPurposeIds, optOutRegions: ["US"], region: from },
      resourcePolicy,
      store,
    });
    await client.initialize();
    await idle();
    return client;
  };
  const permitted = async (from?: string) =>
    (await load(from)).getSnapshot().runtime.permittedPurposeIds;
  /** Lets the held writes go through. */
  const release = async () => {
    const { held } = disk;
    disk.held = undefined;
    for (const go of held ?? []) go();
    await idle();
  };
  return { disk, load, permitted, release };
}

const idle = async () => {
  for (let turn = 0; turn < 5; turn += 1) {
    await pause();
  }
};

/** Lets everything that can go on without the store go on; no real time. */
async function pause() {
  for (let index = 0; index < 60; index += 1) await Promise.resolve();
}

describe("an acceptance still being written when a refusal fails", () => {
  it("does not stay stored once its write lands", async () => {
    for (const again of ["rejectAll", "withdrawConsent"] as const) {
      for (const [region, before] of [
        ["DE", false],
        ["US-CA", false],
        ["US-CA", true],
      ] as const) {
        const { disk, load, permitted, release } = site(region);
        if (before) await (await load()).rejectAll();
        const client = await load();
        disk.held = [];
        disk.full = true;
        void client.acceptAll();
        await idle();
        expect(disk.held).toHaveLength(1);
        // The refusal answers without waiting for the held write.
        await expect(client[again]()).resolves.toMatchObject({
          outcome: "degraded",
        });

        await release();
        const name = `${region} ${again} ${String(before)}`;
        expect(disk.state, name).toBeNull();
        // The page knows that the store is empty.
        await expect(client.adoptStoredDecision(), name).resolves.toBe(
          "unchanged",
        );
        expect(client.getSnapshot().runtime.permittedPurposeIds, name).toEqual(
          [],
        );
        disk.full = false;
        await expect(permitted("DE"), name).resolves.toEqual([]);
      }
    }
  });

  it("does not stay stored when it lands before a clear is answered", async () => {
    for (const again of ["rejectAll", "withdrawConsent"] as const) {
      let late = 0;
      // The write lands while the first clear waits for its answer, then while
      // the second one does, and so on until the refusal needs no more.
      for (let answered = 0; ; answered += 1) {
        const { disk, load, permitted, release } = site("DE");
        const client = await load();
        disk.held = [];
        disk.full = true;
        void client.acceptAll();
        await idle();
        const answers: (() => void)[] = (disk.answers = []);
        const refused = client[again]();
        await idle();
        for (let index = 0; index < answered; index += 1) {
          answers[index]?.();
          await idle();
        }
        if (answers.length <= answered) break;
        late += 1;
        await release();
        disk.answers = undefined;
        answers[answered]?.();
        const name = `${again} ${String(answered)}`;
        await expect(refused, name).resolves.toMatchObject({
          outcome: "degraded",
        });
        await idle();
        expect(disk.state, name).toBeNull();
        disk.full = false;
        await expect(permitted("DE"), name).resolves.toEqual([]);
      }
      expect(late, again).toBeGreaterThan(1);
    }
  });

  // The page reads back what it wrote, and looks once more when that fails. Both
  // can fail, and then it does not know that the acceptance is stored.
  it.each([
    ["", 0],
    [" and its first read-back failed", 1],
    [" and the look after that failed too", 2],
  ])(
    "does not stay stored when the visitor refuses again before the store answers%s",
    async (_, misreads) => {
      for (const [region, first, again] of [
        ["DE", "rejectAll", "withdrawConsent"],
        ["US-CA", "withdrawConsent", "rejectAll"],
      ] as const) {
        for (const saved of [false, true]) {
          const { disk, load, permitted, release } = site(region);
          const client = await load();
          disk.full = true;
          await client.rejectAll();
          disk.held = [];
          void client.acceptAll();
          await idle();
          // After a refusal that failed, the next one asks what is stored. The
          // acceptance lands before that is answered.
          const asked: (() => void)[] = (disk.asked = []);
          const refused = client[first]();
          await idle();
          disk.asked = undefined;
          const name = `${region} ${first} ${String(saved)}`;
          expect(asked, name).toHaveLength(1);
          disk.misreads = misreads;
          await release();
          expect(disk.misreads, name).toBe(0);
          expect(disk.state?.pendingGrant, name).toBeDefined();

          disk.full = !saved;
          const refusedAgain = client[again]();
          await idle();
          asked[0]?.();
          await refused;
          await expect(refusedAgain, name).resolves.toMatchObject({
            outcome: saved ? "committed" : "degraded",
          });
          await idle();
          expect(disk.state?.pendingGrant, name).toBeUndefined();
          disk.full = false;
          await expect(permitted("DE"), name).resolves.toEqual([]);
          // A refusal that was saved also holds where a purpose is on by default.
          if (saved) await expect(permitted(), name).resolves.toEqual([]);
        }
      }
    },
  );

  it("does not stay stored over an older refusal when nothing could be read", async () => {
    for (const [first, again] of [
      ["rejectAll", "withdrawConsent"],
      ["withdrawConsent", "rejectAll"],
    ] as const) {
      for (const saved of [false, true]) {
        const { disk, load, permitted, release } = site("DE");
        await (await load()).rejectAll();
        const client = await load();
        // An acceptance and a refusal that both fail to be saved.
        disk.held = [];
        disk.lost = true;
        const lost = client.acceptAll();
        await idle();
        await release();
        await lost;
        disk.lost = false;
        disk.full = true;
        await client.rejectAll();

        disk.held = [];
        void client.acceptAll();
        await idle();
        const asked: (() => void)[] = (disk.asked = []);
        const refused = client[first]();
        await idle();
        disk.asked = undefined;
        const name = `${first} ${String(saved)}`;
        expect(asked, name).toHaveLength(1);
        // The acceptance lands, and no read answers until the next refusal.
        disk.misreads = 3;
        await release();
        expect(disk.state?.pendingGrant, name).toBeDefined();
        disk.full = !saved;
        const refusedAgain = client[again]();
        await idle();
        asked[0]?.();
        await refused;
        await expect(refusedAgain, name).resolves.toMatchObject({
          outcome: saved ? "committed" : "degraded",
        });
        await idle();
        expect(disk.misreads, name).toBe(0);
        expect(disk.state?.pendingGrant, name).toBeUndefined();
        // Once it is saved, making it again changes nothing.
        if (saved) {
          await expect(client[again](), name).resolves.toMatchObject({
            outcome: "unchanged",
          });
        }
        disk.full = false;
        await expect(permitted(), name).resolves.toEqual([]);
      }
    }
  });

  it("does not stay stored when the refusal before could not clear it either", async () => {
    for (const again of ["rejectAll", "withdrawConsent"] as const) {
      const { disk, load, permitted, release } = site("US-CA");
      await (await load()).rejectAll();
      const client = await load();
      disk.held = [];
      disk.lost = true;
      const lost = client.acceptAll();
      await idle();
      await release();
      await lost;
      disk.lost = false;
      disk.full = true;
      await client.rejectAll();

      disk.held = [];
      void client.acceptAll();
      await idle();
      // This refusal reads the older one once more and cannot be saved.
      await client[again]();
      disk.misreads = 2;
      disk.clearFails = true;
      await release();
      expect(disk.state?.pendingGrant, again).toBeDefined();
      disk.clearFails = false;
      disk.full = false;
      disk.misreads = 2;
      await client[again]();
      await idle();
      expect(disk.state?.pendingGrant, again).toBeUndefined();
      disk.misreads = 0;
      await expect(permitted("DE"), again).resolves.toEqual([]);
    }
  });

  it("does not have a refusal saved over it saved again", async () => {
    const both = ["analytics", "marketing"];
    for (const region of ["DE", "US-CA"]) {
      for (const misreads of [0, 1]) {
        const { disk, load, release } = site(region, both);
        const client = await load();
        disk.held = [];
        void client.savePreferences(["marketing"]);
        await idle();
        const refused = client.withdrawConsent();
        disk.misreads = misreads;
        await release();
        const name = `${region} ${String(misreads)}`;
        await expect(refused, name).resolves.toMatchObject({
          outcome: "committed",
        });
        await expect(client.withdrawConsent(), name).resolves.toMatchObject({
          outcome: "unchanged",
        });
      }
    }
  });

  it("is no longer looked for once a read shows the older refusal", async () => {
    const { disk, load, release } = site("US-CA");
    await (await load()).rejectAll();
    const client = await load();
    const older = disk.state;
    disk.held = [];
    disk.lost = true;
    void client.acceptAll();
    await idle();
    disk.full = true;
    await client.rejectAll();
    // The write is lost, and the look after it fails.
    disk.misreads = 1;
    await release();
    expect(disk.misreads).toBe(0);
    for (let time = 0; time < 2; time += 1) {
      await expect(client.withdrawConsent()).resolves.toMatchObject({
        outcome: "unchanged",
      });
      expect(client.getSnapshot().lastPersistenceStatus).toBe("confirmed");
    }
    expect(disk.state).toEqual(older);
  });

  it("is not looked for when its read-back shows the refusal saved over it", async () => {
    const { disk, load } = site("US-CA");
    const client = await load();
    const asked: (() => void)[] = (disk.asked = []);
    void client.acceptAll();
    await idle();
    expect(asked).toHaveLength(1);
    disk.asked = undefined;
    // The refusal is saved, but the store does not say so.
    disk.mute = true;
    await client.rejectAll();
    const refusal = disk.state;
    expect(refusal?.pendingGrant).toBeUndefined();
    asked[0]?.();
    await idle();
    disk.full = true;
    for (let time = 0; time < 2; time += 1) {
      await expect(client.withdrawConsent()).resolves.toMatchObject({
        outcome: "unchanged",
      });
      expect(client.getSnapshot().lastPersistenceStatus).toBe("confirmed");
    }
    expect(disk.state).toEqual(refusal);
  });

  it.each([1, 2])(
    "does not stay stored when its late clear failed and %i of its reads did",
    async (misreads) => {
      for (const again of ["rejectAll", "withdrawConsent"] as const) {
        const { disk, load, permitted, release } = site("US-CA");
        await (await load()).rejectAll();
        const client = await load();
        disk.held = [];
        void client.acceptAll();
        await idle();
        disk.full = true;
        await client.rejectAll();
        disk.clearFails = true;
        disk.misreads = misreads;
        await release();
        expect(disk.misreads, again).toBe(0);
        expect(disk.state?.pendingGrant, again).toBeDefined();
        disk.clearFails = false;
        disk.full = false;
        // The next refusal cannot read the store, only write to it.
        disk.misreads = 2;
        await client[again]();
        disk.misreads = 0;
        await idle();
        expect(disk.state?.pendingGrant, again).toBeUndefined();
        await expect(permitted(), again).resolves.toEqual([]);
      }
    },
  );

  it("is no longer looked for once another tab's refusal is adopted", async () => {
    const { disk, load, release } = site("US-CA");
    await (await load()).rejectAll();
    const client = await load();
    disk.held = [];
    disk.lost = true;
    void client.acceptAll();
    await idle();
    disk.full = true;
    await client.rejectAll();
    disk.misreads = 1;
    await release();
    disk.full = false;
    disk.lost = false;
    const other = await load();
    await other.acceptAll();
    await other.withdrawConsent();
    await expect(client.adoptStoredDecision()).resolves.toBe("adopted");
    disk.full = true;
    await expect(client.withdrawConsent()).resolves.toMatchObject({
      outcome: "unchanged",
    });
    expect(client.getSnapshot().lastPersistenceStatus).toBe("confirmed");
  });

  it.each(["rejectAll", "withdrawConsent"] as const)(
    "is still looked for by %s when its read was asked for before",
    async (again) => {
      const { disk, load, permitted, release } = site("US-CA");
      await (await load()).rejectAll();
      const client = await load();
      disk.held = [];
      void client.acceptAll();
      await idle();
      disk.full = true;
      await client.rejectAll();
      const asked: (() => void)[] = (disk.asked = []);
      disk.early = true;
      const refused = client[again]();
      await idle();
      disk.asked = undefined;
      disk.early = false;
      expect(asked).toHaveLength(1);
      // The acceptance lands. Nobody can read it back or clear it.
      disk.misreads = 9;
      disk.clearFails = true;
      await release();
      expect(disk.state?.pendingGrant).toBeDefined();
      disk.clearFails = false;
      disk.full = false;
      asked[0]?.();
      await idle();
      disk.misreads = 0;
      await refused;
      await idle();
      expect(disk.state?.pendingGrant).toBeUndefined();
      await expect(permitted()).resolves.toEqual([]);
    },
  );

  it.each([
    ["an acceptance", ["analytics", "marketing"]],
    // The failed refusal keeps this one: it denies a purpose of the default.
    ["a partial objection", ["marketing"]],
  ])(
    "leaves an older refusal alone when the write of %s is known to be lost",
    async (_, chosen) => {
      // Outside a listed region the first refusal clears the older one.
      const { disk, load, release } = site("US-CA", ["analytics", "marketing"]);
      await (await load()).rejectAll();
      const client = await load();
      const older = disk.state;
      disk.held = [];
      disk.lost = true;
      void client.savePreferences(chosen);
      await idle();
      disk.full = true;
      await client.rejectAll();
      // The write ends with an error, and the store shows the older refusal.
      await release();
      expect(disk.state).toEqual(older);
      await expect(client.withdrawConsent()).resolves.toMatchObject({
        outcome: "unchanged",
      });
      expect(client.getSnapshot().lastPersistenceStatus).toBe("confirmed");
      expect(disk.state).toEqual(older);
    },
  );

  it("does not get in the way of a choice made after the refusal", async () => {
    const both = ["analytics", "marketing"];
    for (const [before, chosen] of [
      [false, ["marketing"]],
      [true, both],
    ] as const) {
      // The clear takes so many turns that it can meet the next choice.
      for (const turns of [2, 3, 4]) {
        const { disk, load, permitted, release } = site("US-CA");
        if (before) await (await load()).rejectAll();
        const client = await load();
        disk.held = [];
        disk.full = true;
        void client.acceptAll();
        await idle();
        await client.rejectAll();
        disk.full = false;
        disk.turns = turns;
        const later = client.savePreferences(chosen);
        await idle();
        await release();
        const name = `${String(before)} ${String(chosen)} ${String(turns)}`;
        await expect(later, name).resolves.toMatchObject({
          outcome: "committed",
        });
        disk.turns = undefined;
        await expect(permitted("DE"), name).resolves.toEqual(chosen);
      }
    }
  });

  it.each([
    ["", 0],
    [" and nothing told the page so", 1],
  ])(
    "does not get in the way of the next choice when its write failed%s",
    async (_, misreads) => {
      for (const refuse of ["rejectAll", "withdrawConsent"] as const) {
        for (const step of [0, 1, 4]) {
          const { disk, load, permitted, release } = site("US-CA");
          const client = await load();
          disk.held = [];
          disk.lost = true;
          void client.savePreferences(["marketing"]);
          await idle();
          disk.full = true;
          disk.turns = 1;
          const refused = client[refuse]();
          for (let turn = 0; turn < step; turn += 1) await pause();
          const later = client.savePreferences(["marketing"]);
          disk.misreads = misreads;
          await release();
          await refused;
          disk.full = false;
          const name = `${refuse} ${String(step)}`;
          await expect(later, name).resolves.toMatchObject({
            outcome: "committed",
          });
          disk.turns = undefined;
          await expect(permitted("DE"), name).resolves.toEqual(["marketing"]);
        }
      }
    },
  );

  it("lets the next choice be stored after its write was cleared", async () => {
    for (const next of ["rejectAll", "acceptAll"] as const) {
      const { disk, load, permitted, release } = site("US-CA");
      await (await load()).rejectAll();
      const client = await load();
      disk.held = [];
      disk.full = true;
      void client.acceptAll();
      await idle();
      await client.rejectAll();
      await release();
      disk.full = false;
      await expect(client[next](), next).resolves.toMatchObject({
        outcome: "committed",
      });
      await expect(permitted("DE"), next).resolves.toEqual(
        next === "acceptAll" ? ["analytics", "marketing"] : [],
      );
    }
  });

  it("asks a store that saved the refusal for nothing more", async () => {
    const { disk, load, permitted, release } = site("DE");
    const client = await load();
    disk.held = [];
    void client.acceptAll();
    await idle();
    await expect(client.rejectAll()).resolves.toMatchObject({
      outcome: "committed",
    });
    disk.clears = 0;
    await release();
    expect(disk.clears).toBe(0);
    await expect(permitted()).resolves.toEqual([]);
  });

  it("clears an acceptance whose write has ended no third time", async () => {
    const { disk, load, permitted, release } = site("DE");
    const client = await load();
    disk.held = [];
    const accepted = client.acceptAll();
    await idle();
    disk.full = true;
    await release();
    await accepted;
    expect(disk.state?.pendingGrant).toBeDefined();
    disk.clears = 0;
    await expect(client.rejectAll()).resolves.toMatchObject({
      outcome: "degraded",
    });
    expect(disk.state).toBeNull();
    await idle();
    // The refusal's own two, and no third for a write that is over.
    expect(disk.clears).toBe(2);
    await expect(permitted()).resolves.toEqual([]);
  });

  it("leaves a stored partial objection that was being saved again", async () => {
    const both = ["analytics", "marketing"];
    const { disk, load, permitted, release } = site("US-CA", both);
    await (await load()).savePreferences(["marketing"]);
    const client = await load();
    disk.full = true;
    await client.rejectAll();
    disk.held = [];
    void client.savePreferences(["marketing"]);
    await idle();
    expect(disk.held).toHaveLength(1);
    await expect(client.rejectAll()).resolves.toMatchObject({
      outcome: "degraded",
    });
    await release();
    expect(disk.state?.pendingGrant).toMatchObject({ kind: "restore" });
    disk.full = false;
    await expect(permitted()).resolves.toEqual(["marketing"]);
  });

  it("never lets the next page use a purpose the late choice denied", async () => {
    // In a listed region an empty store permits the purposes that are on by
    // default there, so clearing a choice that denies one would permit it again.
    const both = ["analytics", "marketing"];
    for (const optOut of [undefined, ["analytics"], both]) {
      // The refusal clears a stored choice that permits as much as the default,
      // and then the late one finds nothing to land over.
      const stored = optOut === both ? [["marketing"]] : [];
      for (const first of [undefined, [], ...stored]) {
        for (const late of optOut
          ? [["analytics"], ["marketing"], both]
          : [both]) {
          const { disk, load, permitted, release } = site(
            optOut ? "US-CA" : "DE",
            optOut,
          );
          if (first) await (await load()).savePreferences(first);
          const client = await load();
          disk.held = [];
          void client.savePreferences(late);
          await idle();
          disk.full = true;
          await client.rejectAll();
          const { length } = disk.held;
          await release();
          disk.full = false;
          const name = `${String(optOut)} / ${String(first)} / ${String(late)}`;
          expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
          const next = await permitted();
          expect(
            next.filter((id) => !late.includes(id)),
            name,
          ).toEqual([]);
          // Where no purpose is on by default, nothing of it is left.
          if (length && !optOut) expect(next, name).toEqual([]);
        }
      }
    }
  });

  it("does not get in the way of a second refusal", async () => {
    for (const [region, again] of [
      ["US-CA", "rejectAll"],
      ["DE", "withdrawConsent"],
    ] as const) {
      // The write lands at a step of the second refusal, or after it.
      for (const step of [0, 1, 2, 9]) {
        const { disk, load, permitted, release } = site(region);
        const client = await load();
        disk.held = [];
        disk.full = true;
        void client.acceptAll();
        await idle();
        await client.rejectAll();
        disk.full = false;
        disk.turns = 2;
        const landing = disk.held;
        disk.held = undefined;
        const refused = client[again]();
        for (let turn = 0; turn < step; turn += 1) {
          await pause();
        }
        disk.held = landing;
        await release();
        const name = `${region} ${again} ${String(step)}`;
        await expect(refused, name).resolves.toMatchObject({
          outcome: "committed",
        });
        disk.turns = undefined;
        expect(disk.state?.record, name).toBeDefined();
        await expect(permitted("US-CA"), name).resolves.toEqual([]);
      }
    }
  });

  it("lets the next choice be saved over what a refusal left stored", async () => {
    const both = ["analytics", "marketing"];
    for (const refuse of ["rejectAll", "withdrawConsent"] as const) {
      for (const refusals of [1, 2]) {
        // The next choice is made at any step of the refusals, before the page
        // has read again what the store holds.
        for (const step of [0, 2, 8]) {
          const { disk, load, permitted, release } = site("US-CA", both);
          const client = await load();
          disk.held = [];
          void client.savePreferences(["analytics"]);
          await idle();
          disk.full = true;
          disk.turns = 1;
          const refused = client[refuse]();
          const landed = release();
          const again = refusals === 2 ? client.withdrawConsent() : refused;
          for (let turn = 0; turn < step; turn += 1) {
            await pause();
          }
          const later = client.savePreferences(["marketing"]);
          await Promise.all([refused, again, landed]);
          disk.full = false;
          await later;
          disk.turns = undefined;
          await expect(
            permitted(),
            `${refuse} ${String(refusals)} ${String(step)}`,
          ).resolves.toEqual(["marketing"]);
        }
      }
    }
  });

  it("raises nothing when the late write cannot be cleared", async () => {
    const { disk, load, release } = site("DE");
    const client = await load();
    disk.held = [];
    disk.full = true;
    void client.acceptAll();
    await idle();
    await client.rejectAll();
    disk.clearFails = true;
    // Vitest fails the run on a rejection that nothing handles.
    await release();
    expect(client.getSnapshot().runtime.permittedPurposeIds).toEqual([]);
  });
});
