import {
  CONSENT_RECORD_SCHEMA_VERSION,
  createPolicySnapshot,
  definePolicy,
  type PolicyDefinition,
  type PolicyPurposeDefinition,
} from "@opencookie-dev/core";
import { createCookieDecisionStore } from "@opencookie-dev/core/infrastructure";
import { createConsentCookieReader } from "@opencookie-dev/core/server";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

import { bootstrapOpenCookie } from "./index.js";

// Two moments when the server reader permits more than the browser does. On
// a page load the browser restores the stored decision, and while it saves a
// new choice it keeps the old one beside it. In both it permits nothing until
// it has confirmed what it stores, while the reader reads the stored decision:
// the decision being restored, and for a choice being saved, what both
// decisions grant. It never permits a purpose the stored record does not.

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const KEY = "site_consent";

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

const POLICY: PolicyDefinition = {
  dataCategories: [{ id: "usage-event" }],
  operations: [{ id: "aggregate-measurement" }],
  providers: [{ id: "site-operator" }],
  purposes: [
    purpose("analytics", "Analytics"),
    purpose("advertising", "Advertising"),
  ],
  recipients: [{ id: "site-operator" }],
  retentions: [{ id: "session" }],
};

function installed() {
  const defined = definePolicy(POLICY);
  if (!defined.ok) throw new Error("Test policy must be valid.");
  const snapshot = createPolicySnapshot({
    catalogueRevision: "catalogue-1",
    policy: defined.policy,
    policyVersion: "policy-1",
  });
  return {
    catalogueDigest: snapshot.catalogueDigest,
    catalogueRevision: "catalogue-1",
    decisionSurfaceDigest: snapshot.decisionSurfaceDigest,
    policy: POLICY,
    policyVersion: "policy-1",
  };
}

const INSTALLED = installed();
const reader = createConsentCookieReader({
  installedPolicy: INSTALLED,
  key: KEY,
});

const read = (cookie: string) => reader.read(cookie, { now: Date.now() });

type Decisions = Readonly<Record<string, string>>;

/** The state in the consent cookie, as the browser wrote it. */
interface StoredState {
  readonly pendingGrant?: {
    readonly candidate?: { readonly decisions: Decisions };
    readonly kind: "decision" | "restore";
  };
  readonly record?: { readonly decisions: Decisions };
}

function storedState(cookie: string): StoredState | undefined {
  const pair = cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${KEY}=`));
  return pair === undefined
    ? undefined
    : (JSON.parse(
        decodeURIComponent(pair.slice(KEY.length + 1)),
      ) as StoredState);
}

function grants(decisions: Decisions | undefined): readonly string[] {
  return Object.keys(decisions ?? {})
    .filter((purposeId) => decisions?.[purposeId] === "granted")
    .sort();
}

/** A cookie as a request sent at that moment carries it. */
interface Moment {
  /** What the browser's runtime permits at that moment. */
  readonly browser: readonly string[];
  readonly cookie: string;
  /** A write to the cookie, or a runtime the browser published. */
  readonly source: "publish" | "write";
}

/**
 * A page with the cookie store, given the cookie a page load finds, exactly
 * as the store wrote it.
 */
function page(stored?: string) {
  const window = new Window({ url: "https://app.example.test/" });
  window.document.body.innerHTML = "<main></main>";
  const document = window.document as unknown as Document;
  if (stored !== undefined) document.cookie = stored;
  const moments: Moment[] = [];
  const writes: string[] = [];
  // The store first writes once the bootstrap has returned and read it.
  const capture = (source: Moment["source"]) => {
    moments.push({
      browser: started.client.getSnapshot().runtime.permittedPurposeIds,
      cookie: document.cookie,
      source,
    });
  };
  const store = createCookieDecisionStore({
    hostname: "app.example.test",
    jar: {
      read: () => document.cookie,
      write: (serialized) => {
        document.cookie = serialized;
        writes.push(serialized);
        capture("write");
      },
    },
    key: KEY,
    schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
  });
  const started = bootstrapOpenCookie({
    document,
    installedPolicy: INSTALLED,
    store,
  });
  started.client.subscribe(() => {
    capture("publish");
  });
  return {
    close: () => {
      started.destroy();
      window.close();
    },
    document,
    moments,
    started,
    writes,
  };
}

/** A page load that finds a stored Accept all, and the moments it passes. */
async function restoreOnPageLoad() {
  const first = page();
  await first.started.ready;
  await first.started.client.acceptAll();
  await settle();
  const stored = first.writes.at(-1);
  first.close();
  if (stored === undefined) throw new Error("The first page stored nothing.");

  const loaded = page(stored);
  await loaded.started.ready;
  await settle();
  const permittedOnceRestored =
    loaded.started.client.getSnapshot().runtime.permittedPurposeIds;
  loaded.close();
  return { moments: loaded.moments, permittedOnceRestored };
}

/** A choice of analytics, then Accept all, and the moments the save passes. */
async function saveAcceptAllAfterAnalytics() {
  const saving = page();
  await saving.started.ready;
  await saving.started.client.savePreferences(["analytics"]);
  await settle();
  saving.moments.length = 0;
  await saving.started.client.acceptAll();
  await settle();
  const permittedOnceSaved =
    saving.started.client.getSnapshot().runtime.permittedPurposeIds;
  saving.close();
  return { moments: saving.moments, permittedOnceSaved };
}

/** The runtimes the browser published while the cookie held this marker. */
function publishedDuring(
  moments: readonly Moment[],
  kind: "decision" | "restore",
): readonly Moment[] {
  return moments.filter(
    ({ cookie, source }) =>
      source === "publish" && storedState(cookie)?.pendingGrant?.kind === kind,
  );
}

describe("a server reading the cookie while the browser restores or saves", () => {
  it("reads a decision being restored on a page load as that decision, while the browser permits nothing", async () => {
    const { moments, permittedOnceRestored } = await restoreOnPageLoad();
    const restoring = publishedDuring(moments, "restore");

    expect(restoring.length).toBeGreaterThan(0);
    for (const { browser, cookie } of restoring) {
      expect(grants(storedState(cookie)?.record?.decisions)).toEqual([
        "advertising",
        "analytics",
      ]);
      expect({
        browser,
        reader: read(cookie),
      }).toMatchObject({
        browser: [],
        reader: {
          permittedPurposeIds: ["advertising", "analytics"],
          status: "active",
        },
      });
    }
    // Once the browser has confirmed the decision, it permits the same.
    expect(permittedOnceRestored).toEqual(["advertising", "analytics"]);
  });

  it("reads a choice being saved as what both decisions grant, while the browser permits nothing", async () => {
    const { moments, permittedOnceSaved } = await saveAcceptAllAfterAnalytics();
    const saving = publishedDuring(moments, "decision");

    expect(saving.length).toBeGreaterThan(0);
    for (const { browser, cookie } of saving) {
      const state = storedState(cookie);
      expect({
        candidate: grants(state?.pendingGrant?.candidate?.decisions),
        record: grants(state?.record?.decisions),
      }).toEqual({
        candidate: ["advertising", "analytics"],
        record: ["analytics"],
      });
      expect({
        browser,
        reader: read(cookie),
      }).toMatchObject({
        browser: [],
        reader: { permittedPurposeIds: ["analytics"], status: "active" },
      });
    }
    expect(permittedOnceSaved).toEqual(["advertising", "analytics"]);
  });

  it("never permits a purpose the stored record does not grant, in either window", async () => {
    const restored = await restoreOnPageLoad();
    const saved = await saveAcceptAllAfterAnalytics();
    const moments = [...restored.moments, ...saved.moments];

    expect(
      ["restore", "decision"].map((kind) =>
        moments.some(
          ({ cookie }) => storedState(cookie)?.pendingGrant?.kind === kind,
        ),
      ),
    ).toEqual([true, true]);
    expect(
      moments.flatMap(({ cookie }) => {
        const granted = grants(storedState(cookie)?.record?.decisions);
        return read(cookie).permittedPurposeIds.filter(
          (purposeId) => !granted.includes(purposeId),
        );
      }),
    ).toEqual([]);
  });
});

describe("a server reading a withdrawal", () => {
  it("does not prompt, as the browser does not", async () => {
    const withdrawing = page();
    await withdrawing.started.ready;
    await withdrawing.started.client.acceptAll();
    await settle();
    await withdrawing.started.client.withdrawConsent();
    await settle();

    expect({
      browser:
        withdrawing.started.client.getSnapshot().runtime.consentEvaluation
          .prompt,
      reader: read(withdrawing.document.cookie),
    }).toMatchObject({
      browser: false,
      reader: { permittedPurposeIds: [], prompt: false, status: "withdrawn" },
    });
    withdrawing.close();
  });
});
