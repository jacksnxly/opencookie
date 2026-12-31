import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createLocalStorageDecisionStore,
  createOpenCookie,
  createPolicySnapshot,
  definePolicy,
  defineResourcePolicy,
  type OpenCookie,
  type PolicyDefinition,
  type PolicySnapshot,
} from "@opencookie-dev/core";
import { projectConsentPolicy } from "@opencookie-dev/core/application";
import {
  expandCategorySelection,
  recordConsentDecision,
  resolvePolicyText,
  resolvePurposeDependencies,
  resolvePurposeSelection,
} from "@opencookie-dev/core/domain";
import {
  createAccessEnforcementReconciler,
  projectAccessEnforcementDecisions,
} from "@opencookie-dev/core/infrastructure";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createVanillaBrowserRuntime,
  type VanillaBrowserRuntime,
} from "./browser-runtime.js";
import {
  launcherReplacement,
  mountOpenCookieHost,
  type MountedOpenCookie,
} from "./mount.js";
import { createOpenCookieBrowserBinding } from "./browser-binding.js";
import { mountOpenCookie } from "./public-mount.js";
import { projectPolicyPresentation } from "./policy-presentation.js";
import { composeVanillaProduct } from "./product-composition.js";

// A site that builds its client by hand with an initial record mounts before
// the client's first read, so the runtime starts what that record permits.
// When the first read finds a narrower choice, or a start that failed to read
// recovers and finds one, what the page started must stop. A start that could
// not read the stored choice must not show a banner to a visitor who may have
// chosen already.

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const NOW = 1_700_000_000_000;
const KEY = "opencookie.consent";

const POLICY: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "measure" }],
  providers: [{ id: "site-operator" }],
  purposes: ["advertising", "analytics"].map((id) => ({
    dataCategoryIds: ["usage-event"],
    disclosure: `Uses ${id}.`,
    id,
    label: id,
    operationIds: ["measure"],
    providerIds: ["site-operator"],
    recipientIds: ["site-operator"],
    retentionIds: ["thirteen-months"],
  })) as unknown as PolicyDefinition["purposes"],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "thirteen-months" }],
};

const STORES = { advertising: ["local:ad_*"], analytics: ["local:an_*"] };

const SCRIPTS = ["advertising", "analytics"]
  .map(
    (id) =>
      `<script type="text/plain" data-oc-resource="${id}-script" data-oc-category="${id}" data-oc-type="text/plain"></script>`,
  )
  .join("");

function parts(only?: "advertising") {
  const policy = definePolicy(POLICY);
  if (!policy.ok) throw new Error("Test policy must be valid.");
  const resourcePolicy = defineResourcePolicy({
    policy: policy.policy,
    resources: (only === undefined ? ["advertising", "analytics"] : [only]).map(
      (id) => ({
        access: "optional" as const,
        id: `${id}-script`,
        purposeIds: [id],
        serviceId: "measurement-service",
      }),
    ),
    services: [{ id: "measurement-service" }],
  });
  if (!resourcePolicy.ok) throw new Error("Test resource policy invalid.");
  const snapshot: PolicySnapshot = createPolicySnapshot({
    catalogueRevision: "catalogue-1",
    policy: policy.policy,
    policyVersion: "policy-1",
  });
  return { policy: policy.policy, resourcePolicy, snapshot };
}

function granted(
  snapshot: PolicySnapshot,
  purposeIds: string[],
  recordId = "record-initial",
) {
  const result = recordConsentDecision(
    undefined,
    projectConsentPolicy(snapshot),
    {
      decidedAt: NOW,
      expiresAt: NOW + 86_400_000,
      grantedPurposeIds: purposeIds,
      method: "granular",
      recordId,
    },
  );
  if (!result.ok) throw new Error("Test decision must be valid.");
  return result.record;
}

type Stored = "advertising" | "both" | "grant" | "refusal";

interface PageOptions {
  /** Copies the storage a previous load of the site left behind. */
  readonly carry?: Window;
  /** Reads the stored choice with the page's client, which fails once. */
  readonly failFirstRead?: boolean;
  /** Gives the window the channel tabs announce their decisions on. */
  readonly channel?: true;
  /** How many reads fail, from the first; one when `failFirstRead` is set. */
  readonly failReads?: number;
  /** Makes the first write after the first successful read fail. */
  readonly failWriteOnce?: true;
  /** A stored record, as written by an earlier load, put back before mount. */
  readonly storedRaw?: string;
  /** Makes every write the page's client tries to the store fail. */
  readonly failWrites?: true;
  /** Holds the broadcast of the page's client until `releaseBroadcast`. */
  readonly holdBroadcast?: true;
  /** Names the tab that stored the choice, so its record id differs. */
  readonly storedBy?: string;
  /** The id the initial record carries, as a server that mints one does. */
  readonly initialId?: string;
  /** Mounts with the public `mountOpenCookie`, which takes no hook. */
  readonly publicMount?: true;
  /** The resources the client's policy declares: only the advertising one. */
  readonly resources?: "advertising";
  /** The hook of the mount, so the host runs it in place of the reload. */
  readonly hook?: boolean;
  /** Purposes the client's initial record grants; none by default. */
  readonly initial?: readonly string[];
  readonly launcher?: false;
  readonly sessionStorage?: "throws";
  /** A choice another tab stored before this load. */
  readonly stored?: Stored;
}

/** Stores a choice as another tab would, through a client of its own. */
async function storeElsewhere(window: Window, decision: Stored, name = "tab") {
  const { resourcePolicy, snapshot } = parts();
  let ids = 0;
  const other = createOpenCookie({
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-${name}-${String((ids += 1))}`,
    now: () => NOW,
    policySnapshot: snapshot,
    reconcile: () => Promise.resolve(),
    resourcePolicy: resourcePolicy.resourcePolicy,
    store: createLocalStorageDecisionStore({
      key: KEY,
      schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
      storage: window.localStorage,
    }),
  });
  await other.initialize();
  if (decision === "refusal") await other.rejectAll();
  else {
    await other.savePreferences(
      decision === "both"
        ? ["advertising", "analytics"]
        : decision === "advertising"
          ? ["advertising"]
          : ["analytics"],
    );
  }
}

function copyStorage(from: Storage, to: Storage): void {
  for (let index = 0; index < from.length; index += 1) {
    const key = from.key(index);
    if (key !== null) to.setItem(key, from.getItem(key) ?? "");
  }
}

/** One load of a page whose client is built by hand, as bootstrap wires it. */
async function loadPage(options: PageOptions = {}) {
  const window = new Window({ url: "https://app.example.test/" });
  if (options.carry !== undefined) {
    copyStorage(options.carry.localStorage, window.localStorage);
    copyStorage(options.carry.sessionStorage, window.sessionStorage);
  }
  if (options.sessionStorage === "throws") {
    Object.defineProperty(window, "sessionStorage", {
      configurable: true,
      value: {
        getItem: () => {
          throw new Error("sessionStorage is unavailable.");
        },
        removeItem: () => {
          throw new Error("sessionStorage is unavailable.");
        },
        setItem: () => {
          throw new Error("sessionStorage is unavailable.");
        },
      },
    });
  }
  if (options.channel === true) {
    Object.defineProperty(window, "BroadcastChannel", {
      configurable: true,
      value: globalThis.BroadcastChannel,
    });
  }
  window.document.body.innerHTML = `<main></main>${SCRIPTS}<footer><a href="#privacy" data-oc-open-preferences>Cookie settings</a></footer>`;
  const document = window.document as unknown as Document;
  const reload = vi
    .spyOn(window.location, "reload")
    .mockImplementation(() => undefined);
  if (options.stored !== undefined) {
    window.localStorage.removeItem(KEY);
    await storeElsewhere(window, options.stored, options.storedBy ?? "seed");
  }
  if (options.storedRaw !== undefined) {
    window.localStorage.setItem(KEY, options.storedRaw);
  }
  // What the vendors wrote while the page ran.
  window.localStorage.setItem("an_1", "vendor-id");
  window.localStorage.setItem("ad_1", "vendor-id");

  const { policy, resourcePolicy, snapshot } = parts(options.resources);
  let reads = 0;
  let readSucceeded = false;
  let writeFailed = false;
  let ids = 0;
  // A page that starts from a record holds its first read until the test has
  // seen what that record started.
  let release = (): void => undefined;
  const gate =
    options.initial === undefined
      ? undefined
      : new Promise<void>((resolve) => {
          release = resolve;
        });
  let releaseBroadcast = (): void => undefined;
  const broadcastHeld = new Promise<void>((resolve) => {
    releaseBroadcast = resolve;
  });
  let enforce: (plan: unknown) => Promise<void> = () => Promise.resolve();
  const inner = createLocalStorageDecisionStore({
    key: KEY,
    schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
    storage: window.localStorage,
  });
  const client: OpenCookie = createOpenCookie({
    ...(options.holdBroadcast === true
      ? { broadcast: () => broadcastHeld }
      : {}),
    consentDurationMs: 86_400_000,
    idGenerator: (kind) => `${kind}-page-${String((ids += 1))}`,
    ...(options.initial === undefined
      ? {}
      : {
          initialRecord: granted(
            snapshot,
            [...options.initial],
            options.initialId,
          ),
        }),
    now: () => NOW,
    policySnapshot: snapshot,
    reconcile: (effect) => enforce(effect),
    resourcePolicy: resourcePolicy.resourcePolicy,
    store: {
      ...inner,
      ...(options.failWrites === true
        ? {
            compareAndSet: () => Promise.reject(new Error("Write failed.")),
          }
        : {}),
      ...(options.failWriteOnce === true
        ? {
            compareAndSet: (
              ...args: Parameters<typeof inner.compareAndSet>
            ) => {
              if (readSucceeded && !writeFailed) {
                writeFailed = true;
                return Promise.reject(new Error("Write failed."));
              }
              return inner.compareAndSet(...args);
            },
          }
        : {}),
      read: async (...args) => {
        reads += 1;
        if (reads === 1) await gate;
        if (
          (options.failReads ?? (options.failFirstRead === true ? 1 : 0)) >=
          reads
        ) {
          throw new Error("The decision store is offline.");
        }
        readSucceeded = true;
        return inner.read(...args);
      },
    },
  });
  const hook = vi.fn<(revoked: readonly string[]) => void>();
  let mounted: MountedOpenCookie | VanillaBrowserRuntime;
  if (options.publicMount === true) {
    mounted = mountOpenCookie({
      client,
      document,
      onError: () => undefined,
      purposeStores: STORES,
    });
  } else if (options.hook === true) {
    mounted = mountOpenCookieHost(
      {
        client,
        document,
        onError: () => undefined,
        purposeStores: STORES,
      },
      (given, purposeId) =>
        resolvePurposeDependencies(given, { [purposeId]: "granted" }),
      resolvePurposeSelection,
      expandCategorySelection,
      projectPolicyPresentation,
      undefined,
      hook,
      resolvePolicyText,
      launcherReplacement(options.launcher),
    );
  } else {
    mounted = createVanillaBrowserRuntime({
      categoryDependencyResolver: resolvePurposeSelection,
      categoryResolver: expandCategorySelection,
      document,
      keepStorageName: (name) => name === KEY,
      knownPurposeIds: new Set(policy.purposes.map(({ id }) => id)),
      onError: () => undefined,
      ownEntryPoint: launcherReplacement(options.launcher),
      prepareProduct: () => (context) => {
        const reconciler = createAccessEnforcementReconciler({
          resources: context.controllers,
        });
        enforce = (effect) => {
          const { runtime } = effect as {
            runtime: Parameters<typeof projectAccessEnforcementDecisions>[0];
          };
          context.reconciled(
            effect as Parameters<typeof context.reconciled>[0],
          );
          return context.runWhileActive(async () => {
            await reconciler.reconcile(
              projectAccessEnforcementDecisions(
                (runtime as unknown as { effectiveAccess: never })
                  .effectiveAccess,
              ),
            );
          });
        };
        return composeVanillaProduct({
          client,
          enforceCurrentAccess: () =>
            enforce({
              runtime: client.getSnapshot().runtime,
              transitionId: "start",
            }),
          now: () => NOW,
        });
      },
      purposeResolver: (given, purposeId) =>
        resolvePurposeDependencies(given, { [purposeId]: "granted" }),
      purposeStores: STORES,
      sectionResolver: projectPolicyPresentation,
      textResolver: resolvePolicyText,
    });
  }
  const started = (id: string) =>
    document.querySelector(`script[data-oc-active-resource="${id}-script"]`) !==
    null;
  /** Starts what the record permits, then releases the first read. */
  const begin = async (): Promise<void> => {
    // The runtime itself enforces only once the first read settles, so the
    // site's own start enforces the starting record while the read is held.
    await enforce({
      runtime: client.getSnapshot().runtime,
      transitionId: "start",
    });
    await settle();
    release();
  };
  return {
    bar: () => document.querySelector(".oc-bar"),
    begin,
    client,
    dialogOpen: () => document.querySelector("dialog")?.open === true,
    document,
    /** Holds each effect that permits something until `answered` resolves. */
    holdReconcile: (answered: Promise<void>) => {
      enforce = (effect) =>
        (effect as { runtime: { permittedPurposeIds: readonly string[] } })
          .runtime.permittedPurposeIds.length > 0
          ? answered
          : Promise.resolve();
    },
    hook,
    launcher: () => document.querySelector(".oc-launcher"),
    mounted,
    release: () => {
      releaseBroadcast();
    },
    reload,
    started,
    window,
  };
}

type Page = Awaited<ReturnType<typeof loadPage>>;

function close(page: Page): void {
  page.mounted.destroy();
  page.window.close();
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a page whose client starts from an initial record", () => {
  it("reloads once when the first read narrows the starting record", async () => {
    const page = await loadPage({ initial: ["analytics"], stored: "refusal" });
    await page.begin();
    expect(page.started("analytics")).toBe(true);

    await page.mounted.ready;
    await settle();

    expect(page.reload).toHaveBeenCalledTimes(1);
    expect(page.window.localStorage.getItem("an_1")).toBeNull();
    close(page);
  });

  it("still hands on a narrowed start when the client rejects a choice made during it", async () => {
    const page = await loadPage({
      hook: true,
      initial: ["advertising", "analytics"],
      stored: "advertising",
    });
    let answer = (): void => undefined;
    page.holdReconcile(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    void page.begin();
    answer();
    page.holdReconcile(new Promise(() => undefined));
    await settle();
    await settle();

    await expect(
      page.client.savePreferences(["unknown-purpose"]),
    ).resolves.toMatchObject({ outcome: "rejected" });
    await page.mounted.ready;
    await settle();

    expect(page.hook.mock.calls).toEqual([[["analytics"]]]);
    close(page);
  });

  it("hands each purpose to the hook once when the starting record and the late read permitted it", async () => {
    const page = await loadPage({
      failFirstRead: true,
      hook: true,
      initial: ["analytics"],
      stored: "grant",
    });
    await page.begin();
    await expect(page.mounted.ready).rejects.toThrow();
    let answer = (): void => undefined;
    page.holdReconcile(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    void page.client.refresh();
    await settle();

    const choice = page.client.rejectAll();
    page.client.openPreferences();
    answer();
    await choice;
    await settle();

    const revoked = page.hook.mock.calls.flatMap(([ids]) => ids);
    expect(revoked).toContain("analytics");
    expect(new Set(revoked).size).toBe(revoked.length);
    close(page);
  });

  it("hands a purpose the first read left out to the hook once, not again with the next choice", async () => {
    const page = await loadPage({
      hook: true,
      initial: ["analytics"],
      stored: "refusal",
    });
    await page.begin();
    await page.mounted.ready;
    await settle();
    expect(page.hook.mock.calls).toEqual([[["analytics"]]]);

    await page.client.savePreferences(["advertising"]);
    await settle();

    expect(page.hook.mock.calls).toEqual([[["analytics"]], [[]]]);
    close(page);
  });

  it("hands a narrowed starting record to onDecisionStored instead of reloading", async () => {
    const page = await loadPage({
      hook: true,
      initial: ["analytics"],
      stored: "refusal",
    });
    await page.begin();

    await page.mounted.ready;
    await settle();

    expect(page.hook).toHaveBeenCalledTimes(1);
    expect(page.hook).toHaveBeenCalledWith(["analytics"]);
    expect(page.reload).not.toHaveBeenCalled();
    expect(page.window.localStorage.getItem("an_1")).toBeNull();
    close(page);
  });

  it("does not reload twice for the same narrowed starting record", async () => {
    const first = await loadPage({
      initial: ["advertising", "analytics"],
      stored: "advertising",
    });
    await first.begin();
    await first.mounted.ready;
    await settle();
    expect(first.reload).toHaveBeenCalledTimes(1);

    const second = await loadPage({
      carry: first.window,
      initial: ["advertising", "analytics"],
    });
    await second.begin();
    await second.mounted.ready;
    await settle();
    expect(second.reload).not.toHaveBeenCalled();
    expect(second.window.localStorage.getItem("an_1")).toBeNull();

    const third = await loadPage({
      carry: second.window,
      initial: ["advertising", "analytics"],
      stored: "refusal",
    });
    await third.begin();
    await third.mounted.ready;
    await settle();
    expect(third.reload).toHaveBeenCalledTimes(1);
    close(first);
    close(second);
    close(third);
  });

  it("does not reload without sessionStorage", async () => {
    const page = await loadPage({
      initial: ["analytics"],
      sessionStorage: "throws",
      stored: "refusal",
    });
    await page.begin();
    expect(page.started("analytics")).toBe(true);

    await page.mounted.ready;
    await settle();

    expect(page.reload).not.toHaveBeenCalled();
    expect(page.window.localStorage.getItem("an_1")).toBeNull();
    close(page);
  });

  it("changes nothing when the first read permits what the starting record does", async () => {
    for (const stored of ["grant", "both"] as const) {
      for (const hook of [false, true]) {
        const page = await loadPage({
          hook,
          initial: ["analytics"],
          stored,
        });
        await page.begin();
        await page.mounted.ready;
        await settle();

        expect(page.reload).not.toHaveBeenCalled();
        expect(page.hook).not.toHaveBeenCalled();
        expect(page.window.localStorage.getItem("an_1")).toBe("vendor-id");
        close(page);
      }
    }
  });

  it("reloads once when a late read narrows the starting record", async () => {
    const page = await loadPage({
      failFirstRead: true,
      initial: ["analytics"],
    });
    await page.begin();
    await expect(page.mounted.ready).rejects.toThrow();
    await settle();
    expect(page.reload).not.toHaveBeenCalled();

    await storeElsewhere(page.window, "refusal");
    await page.client.refresh();
    await settle();

    expect(page.reload).toHaveBeenCalledTimes(1);
    expect(page.window.localStorage.getItem("an_1")).toBeNull();
    close(page);

    const hooked = await loadPage({
      failFirstRead: true,
      hook: true,
      initial: ["analytics"],
    });
    await hooked.begin();
    await expect(hooked.mounted.ready).rejects.toThrow();
    await settle();
    await storeElsewhere(hooked.window, "refusal");
    await hooked.client.refresh();
    await settle();

    expect(hooked.hook).toHaveBeenCalledTimes(1);
    expect(hooked.hook).toHaveBeenCalledWith(["analytics"]);
    expect(hooked.reload).not.toHaveBeenCalled();
    close(hooked);
  });
});

describe("a page whose start failed to read the stored choice", () => {
  it("shows the launcher after a failed start", async () => {
    const page = await loadPage({ failFirstRead: true });
    await expect(page.mounted.ready).rejects.toThrow();
    await settle();

    expect(page.bar()).toBeNull();
    expect(page.launcher()).not.toBeNull();
    close(page);

    const own = await loadPage({ failFirstRead: true, launcher: false });
    await expect(own.mounted.ready).rejects.toThrow();
    await settle();

    expect(own.bar()).toBeNull();
    expect(own.launcher()).toBeNull();
    own.document
      .querySelector<HTMLElement>("[data-oc-open-preferences]")
      ?.click();
    expect(own.dialogOpen()).toBe(true);
    close(own);
  });

  it("shows the banner once a later read finds no choice", async () => {
    const page = await loadPage({ failFirstRead: true });
    await expect(page.mounted.ready).rejects.toThrow();
    await settle();
    expect(page.bar()).toBeNull();
    expect(page.launcher()).not.toBeNull();

    await page.client.refresh();
    await settle();

    expect(page.bar()).not.toBeNull();
    close(page);
  });

  it("keeps the launcher once a later read finds a choice", async () => {
    const page = await loadPage({ failFirstRead: true });
    await expect(page.mounted.ready).rejects.toThrow();
    await settle();

    await storeElsewhere(page.window, "grant");
    await page.client.refresh();
    await settle();

    expect(page.bar()).toBeNull();
    expect(page.launcher()).not.toBeNull();
    close(page);
  });

  it("does not open the choices by itself after a failed start", async () => {
    const page = await loadPage({ failFirstRead: true });
    await expect(page.mounted.ready).rejects.toThrow();
    await settle();

    expect(page.dialogOpen()).toBe(false);
    expect(page.launcher()).not.toBeNull();
    close(page);

    const own = await loadPage({ failFirstRead: true, launcher: false });
    await expect(own.mounted.ready).rejects.toThrow();
    await settle();

    expect(own.dialogOpen()).toBe(false);
    expect(own.launcher()).toBeNull();
    close(own);
  });

  it("opens the choices from the launcher after a failed start and shows the launcher again once they close", async () => {
    const page = await loadPage({ failFirstRead: true });
    await expect(page.mounted.ready).rejects.toThrow();
    await settle();

    (page.launcher() as HTMLElement | null)?.click();
    await settle();
    expect(page.dialogOpen()).toBe(true);

    page.document
      .querySelector<HTMLElement>('dialog [data-oc-action="close"]')
      ?.click();
    await settle();

    expect(page.dialogOpen()).toBe(false);
    expect(page.launcher()).not.toBeNull();
    expect(page.bar()).toBeNull();
    close(page);
  });
});

describe("what a narrowed start is judged on and guarded by", () => {
  const KEY_NARROWED = "opencookie.narrowed-start";

  it("does not reload when a late read restores a grant the starting record permits", async () => {
    for (const hook of [false, true]) {
      for (const through of ["refresh", "channel"] as const) {
        const page = await loadPage({
          channel: true,
          failFirstRead: true,
          hook,
          initial: ["analytics"],
        });
        await page.begin();
        await expect(page.mounted.ready).rejects.toThrow();
        await settle();
        await storeElsewhere(page.window, "grant");

        if (through === "refresh") await page.client.refresh();
        else {
          const other = new BroadcastChannel("opencookie-decision");
          other.postMessage("record-other-1:1");
          await new Promise((resolve) => setTimeout(resolve, 600));
          other.close();
        }
        await settle();

        expect(page.reload).not.toHaveBeenCalled();
        expect(page.hook).not.toHaveBeenCalled();
        expect(page.window.sessionStorage.getItem(KEY_NARROWED)).toBeNull();
        close(page);
      }
    }
  });

  it("does not reload while the visitor's choice after a failed start is stored", async () => {
    for (const ticked of [true, false]) {
      const page = await loadPage({
        failFirstRead: true,
        initial: ["analytics"],
      });
      await page.begin();
      await expect(page.mounted.ready).rejects.toThrow();
      await settle();
      (page.launcher() as HTMLElement | null)?.click();
      await settle();
      // A refusal after a start that ran a script reloads, but only once the
      // choice is stored; a choice that keeps what ran never reloads.
      const storedAtReload: boolean[] = [];
      page.reload.mockImplementation(() => {
        storedAtReload.push(
          page.client.getSnapshot().record !== undefined &&
            page.window.localStorage.getItem(KEY) !== null,
        );
      });
      const input = [
        ...page.document.querySelectorAll<HTMLInputElement>("dialog input"),
      ].find((box) => box.parentElement?.textContent.includes("analytics"));
      // The choices start from what the starting record permits.
      if (input !== undefined) {
        input.checked = ticked;
        input.dispatchEvent(
          new page.window.Event("change", { bubbles: true }) as never,
        );
      }
      page.document
        .querySelector<HTMLElement>('dialog [data-oc-action="save"]')
        ?.click();
      await settle();
      await settle();

      expect(storedAtReload).toEqual(ticked ? [] : [true]);
      expect(page.window.localStorage.getItem(KEY)).not.toBeNull();
      expect(page.client.getSnapshot().record?.method).toBe("granular");
      close(page);
    }
  });

  it("reloads at most once per session when every load makes up a new starting record", async () => {
    let reloads = 0;
    let previous: Window | undefined;
    const pages: Page[] = [];
    for (const [index, id] of ["record-a", "record-b", "record-c"].entries()) {
      const page = await loadPage({
        ...(previous === undefined ? {} : { carry: previous }),
        initial: ["analytics"],
        initialId: id,
        ...(index === 0 ? { stored: "refusal" as const } : {}),
      });
      await page.begin();
      await page.mounted.ready;
      await settle();
      reloads += page.reload.mock.calls.length;
      previous = page.window;
      pages.push(page);
    }

    expect(reloads).toBe(1);
    for (const page of pages) close(page);
  });

  it("keeps the guard unused when a narrowed page does not reload", async () => {
    const first = await loadPage({
      initial: ["analytics"],
      publicMount: true,
      resources: "advertising",
      stored: "refusal",
    });
    await first.begin();
    await first.mounted.ready;
    await settle();
    expect(first.reload).not.toHaveBeenCalled();
    expect(first.window.sessionStorage.getItem(KEY_NARROWED)).toBeNull();

    const second = await loadPage({
      carry: first.window,
      initial: ["analytics"],
      publicMount: true,
    });
    await second.begin();
    await second.mounted.ready;
    await settle();
    expect(second.reload).toHaveBeenCalledTimes(1);
    close(first);
    close(second);
  });

  it("reloads a page mounted with mountOpenCookie once when its first read blocks a resource the starting record allowed", async () => {
    const first = await loadPage({
      initial: ["analytics"],
      publicMount: true,
      stored: "refusal",
    });
    await first.begin();
    await first.mounted.ready;
    await settle();
    expect(first.reload).toHaveBeenCalledTimes(1);

    const second = await loadPage({
      carry: first.window,
      initial: ["analytics"],
      publicMount: true,
    });
    await second.begin();
    await second.mounted.ready;
    await settle();
    expect(second.reload).not.toHaveBeenCalled();
    close(first);
    close(second);
  });

  it("runs the hook without sessionStorage and does not reload", async () => {
    const page = await loadPage({
      hook: true,
      initial: ["analytics"],
      sessionStorage: "throws",
      stored: "refusal",
    });
    await page.begin();
    await page.mounted.ready;
    await settle();

    expect(page.hook).toHaveBeenCalledTimes(1);
    expect(page.hook).toHaveBeenCalledWith(["analytics"]);
    expect(page.reload).not.toHaveBeenCalled();
    close(page);
  });
});

describe("what judges a narrowed start, once per mount", () => {
  it("does not reload when the start's restore is still pending after a failed staging write", async () => {
    for (const hook of [false, true]) {
      const page = await loadPage({
        failWrites: true,
        hook,
        initial: ["analytics"],
        stored: "grant",
      });
      await page.begin();
      await page.mounted.ready;
      await settle();

      expect(page.reload).not.toHaveBeenCalled();
      expect(page.hook).not.toHaveBeenCalled();
      expect(
        page.window.sessionStorage.getItem("opencookie.narrowed-start"),
      ).toBeNull();
      close(page);
    }
  });

  it("does not reload while a choice made during the late read's restore is stored", async () => {
    const page = await loadPage({
      failFirstRead: true,
      holdBroadcast: true,
      initial: ["analytics"],
    });
    await page.begin();
    await expect(page.mounted.ready).rejects.toThrow();
    await settle();
    await storeElsewhere(page.window, "advertising");
    void page.client.refresh();
    await settle();
    // The bar shows while the restored grant is pending.
    page.document
      .querySelector<HTMLElement>('[data-oc-action="accept-all"]')
      ?.click();
    await settle();
    page.release();
    await settle();
    await settle();

    expect(page.reload).not.toHaveBeenCalled();
    close(page);
  });

  it("does not reload while a choice made during the start's restore is stored", async () => {
    const page = await loadPage({
      holdBroadcast: true,
      initial: ["analytics"],
      stored: "advertising",
    });
    await page.begin();
    // The bar comes after the wait of up to half a second.
    await new Promise((resolve) => setTimeout(resolve, 600));
    page.document
      .querySelector<HTMLElement>('[data-oc-action="accept-all"]')
      ?.click();
    await settle();
    page.release();
    await page.mounted.ready;
    await settle();
    await settle();

    expect(page.reload).not.toHaveBeenCalled();
    close(page);
  });
});

describe("a narrowed start that is guarded by the stored choice's identity", () => {
  it("reloads again when a different stored choice leaves out the same purposes", async () => {
    const first = await loadPage({
      initial: ["analytics"],
      stored: "refusal",
      storedBy: "one",
    });
    await first.begin();
    await first.mounted.ready;
    await settle();
    expect(first.reload).toHaveBeenCalledTimes(1);

    const second = await loadPage({
      carry: first.window,
      initial: ["analytics"],
      stored: "refusal",
      storedBy: "two",
    });
    await second.begin();
    await second.mounted.ready;
    await settle();

    expect(second.reload).toHaveBeenCalledTimes(1);
    close(first);
    close(second);
  });
});

describe("a binding whose client starts from an initial record", () => {
  function bindingLoad(carry?: Window) {
    const window = new Window({ url: "https://app.example.test/" });
    if (carry !== undefined) {
      copyStorage(carry.localStorage, window.localStorage);
      copyStorage(carry.sessionStorage, window.sessionStorage);
    }
    window.document.body.innerHTML = `<main></main>${SCRIPTS}`;
    const document = window.document as unknown as Document;
    const reload = vi
      .spyOn(window.location, "reload")
      .mockImplementation(() => undefined);
    window.localStorage.setItem("an_1", "vendor-id");
    const { resourcePolicy, snapshot } = parts();
    let reads = 0;
    let client: OpenCookie | undefined;
    const binding = createOpenCookieBrowserBinding({
      createClient: (ports) => {
        const inner = createLocalStorageDecisionStore({
          key: KEY,
          schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
          storage: ports.storage,
        });
        client = createOpenCookie({
          consentDurationMs: 86_400_000,
          idGenerator: ports.idGenerator,
          initialRecord: granted(snapshot, ["analytics"]),
          now: () => NOW,
          policySnapshot: snapshot,
          reconcile: ports.reconcile,
          resourcePolicy: resourcePolicy.resourcePolicy,
          store: {
            ...inner,
            read: async (...args) => {
              reads += 1;
              if (reads === 1)
                throw new Error("The decision store is offline.");
              return inner.read(...args);
            },
          },
        });
        return client;
      },
      now: () => NOW,
    });
    const mounted = binding.mount({
      document,
      onError: () => undefined,
      purposeStores: STORES,
    });
    if (client === undefined) throw new Error("No client.");
    return { client, document, mounted, reload, window };
  }

  /** A load whose script, added after the failed start, starts from the record. */
  async function narrowedLoad(carry?: Window) {
    const page = bindingLoad(carry);
    await expect(page.mounted.ready).rejects.toThrow();
    await settle();
    // The runtime enforces what the page adds after the failed start against
    // the starting record, so the script starts before the late read.
    for (const source of page.document.querySelectorAll(
      "script[data-oc-resource]",
    )) {
      source.replaceWith(source.cloneNode(true));
    }
    await settle();
    const started =
      page.document.querySelector(
        'script[data-oc-active-resource="analytics-script"]',
      ) !== null;
    if (carry === undefined) await storeElsewhere(page.window, "refusal");
    await page.client.refresh();
    await settle();
    return { ...page, started };
  }

  it("reloads once per session when the binding started a script from the starting record and a late read narrows it away", async () => {
    const first = await narrowedLoad();
    expect(first.started).toBe(true);
    expect(first.reload).toHaveBeenCalledTimes(1);
    expect(first.window.localStorage.getItem("an_1")).toBeNull();

    const second = await narrowedLoad(first.window);
    expect(second.started).toBe(true);
    expect(second.reload).not.toHaveBeenCalled();
    expect(second.window.localStorage.getItem("an_1")).toBeNull();
    first.mounted.destroy();
    second.mounted.destroy();
    first.window.close();
    second.window.close();
  });
});

describe("what cancels or waits for a narrowed start's judgment", () => {
  const KEY_NARROWED = "opencookie.narrowed-start";

  it("reloads when a choice that stored nothing came before a late read that narrows", async () => {
    // Through the public mountOpenCookie.
    const page = await loadPage({
      failReads: 2,
      initial: ["analytics"],
      publicMount: true,
    });
    await page.begin();
    await expect(page.mounted.ready).rejects.toThrow();
    await settle();
    (page.launcher() as HTMLElement | null)?.click();
    await settle();
    page.document
      .querySelector<HTMLElement>('dialog [data-oc-action="save"]')
      ?.click();
    await settle();
    expect(page.window.localStorage.getItem(KEY)).toBeNull();

    await storeElsewhere(page.window, "refusal");
    await page.client.refresh();
    await settle();

    expect(page.reload).toHaveBeenCalledTimes(1);
    close(page);
  });

  it("reloads when Try saving again completes a restore narrower than the starting record", async () => {
    const page = await loadPage({
      failWriteOnce: true,
      initial: ["advertising", "analytics"],
      publicMount: true,
      stored: "advertising",
    });
    await page.begin();
    await page.mounted.ready;
    await settle();
    expect(page.reload).not.toHaveBeenCalled();

    page.document
      .querySelector<HTMLElement>('[data-oc-action="retry-pending-grant"]')
      ?.click();
    await settle();
    await settle();

    expect(page.reload).toHaveBeenCalledTimes(1);
    close(page);
  });

  it("reloads when Try saving again completes a late read's restore narrower than the starting record", async () => {
    const page = await loadPage({
      failFirstRead: true,
      failWriteOnce: true,
      initial: ["advertising", "analytics"],
      publicMount: true,
    });
    await page.begin();
    await expect(page.mounted.ready).rejects.toThrow();
    await settle();
    await storeElsewhere(page.window, "advertising");
    await page.client.refresh();
    await settle();
    expect(page.reload).not.toHaveBeenCalled();

    page.document
      .querySelector<HTMLElement>('[data-oc-action="retry-pending-grant"]')
      ?.click();
    await settle();
    await settle();

    expect(page.reload).toHaveBeenCalledTimes(1);
    close(page);
  });

  it("reloads each narrowed pair at most once per session when two pairs alternate", async () => {
    const first = await loadPage({
      initial: ["analytics"],
      stored: "refusal",
      storedBy: "one",
    });
    await first.begin();
    await first.mounted.ready;
    await settle();
    const firstRecord = first.window.localStorage.getItem(KEY);
    expect(first.reload).toHaveBeenCalledTimes(1);

    const second = await loadPage({
      carry: first.window,
      initial: ["analytics"],
      stored: "refusal",
      storedBy: "two",
    });
    await second.begin();
    await second.mounted.ready;
    await settle();
    expect(second.reload).toHaveBeenCalledTimes(1);

    const third = await loadPage({
      carry: second.window,
      initial: ["analytics"],
      ...(firstRecord === null ? {} : { storedRaw: firstRecord }),
    });
    await third.begin();
    await third.mounted.ready;
    await settle();

    expect(third.reload).not.toHaveBeenCalled();
    expect(
      third.window.sessionStorage.getItem(KEY_NARROWED)?.split("\n"),
    ).toHaveLength(2);
    close(first);
    close(second);
    close(third);
  });
});
