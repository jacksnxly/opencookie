import { expect, test, type Page } from "@playwright/test";

// The plain fixture's page for a choice whose storage fails. The page has one
// analytics script that writes `oc_optional_loaded`. The visitor accepts all,
// the script runs, and the decision then expires, as when the device slept.
// The visitor saves the same choice again, but the write that activates the
// new choice throws, so OpenCookie corrects the page: it blocks the script,
// deletes what the script declared and tells the page. Two tests drive it:
// one where the script's cookie cannot be deleted, and one where it can. The
// page must hear that analytics is revoked either way, and only after the
// cleanup has run. The page exists on the plain-cdn fixture alone.
const ROUTE = "/__failed-correction";
const CHANGE_EVENT = "opencookie:change";
const CONSENT_KEY = "opencookie.consent";
const VENDOR_COOKIE = "oc_optional_loaded=1";

type Heard = {
  /** The document that reported it; a correction may reload the tab. */
  readonly doc: string;
  /** `document.cookie` when the page heard the change. */
  readonly cookie: string;
  readonly detail: {
    readonly permitted: readonly string[];
    readonly restored: boolean;
    readonly revoked: readonly string[];
  };
};
/** One write of the consent record made after the test armed the failure. */
type ArmedWrite = { readonly doc: string; readonly threw: boolean };
type Uncaught = { readonly doc: string; readonly text: string };

/**
 * Reports to the test, as they happen, every change event, every armed write
 * of the consent record and every uncaught error, so the reports survive a
 * reload. It wraps the cookie accessor, which can ignore deleting the
 * vendor's cookie, and the consent record's storage, which fails from the
 * second armed write on, like the unit test's `failingActivation`.
 */
async function installHarness(page: Page, undeletable: boolean) {
  const heard: Heard[] = [];
  const writes: ArmedWrite[] = [];
  const uncaught: Uncaught[] = [];
  await page.exposeFunction("__ocHeard", (entry: Heard) => {
    heard.push(entry);
  });
  await page.exposeFunction("__ocWrite", (entry: ArmedWrite) => {
    writes.push(entry);
  });
  await page.exposeFunction("__ocUncaught", (entry: Uncaught) => {
    uncaught.push(entry);
  });
  await page.addInitScript(
    ({ changeEvent, consentKey, ignoreDeletion }) => {
      // Not crypto.randomUUID: the fixture's origin is not a secure context.
      const doc = Math.random().toString(36).slice(2, 10);
      const report = window as unknown as {
        __ocHeard: (entry: Heard) => Promise<void>;
        __ocUncaught: (entry: Uncaught) => Promise<void>;
        __ocWrite: (entry: ArmedWrite) => Promise<void>;
      };
      const real = Object.getOwnPropertyDescriptor(
        Document.prototype,
        "cookie",
      );
      if (real?.get === undefined || real.set === undefined) {
        throw new Error("The cookie accessor is missing.");
      }
      const { get, set } = real;
      Object.defineProperty(document, "cookie", {
        configurable: true,
        get: () => get.call(document) as string,
        set: (source: string) => {
          const isVendorDeletion =
            /^oc_optional_/u.test(source) && /max-age=0/iu.test(source);
          if (ignoreDeletion && isVendorDeletion) return;
          set.call(document, source);
        },
      });

      let armedWrites: number | undefined;
      Object.defineProperty(window, "__ocArm", {
        value: () => {
          armedWrites = 0;
        },
      });
      const realSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function setItem(key, value) {
        if (
          this === window.localStorage &&
          key === consentKey &&
          armedWrites !== undefined
        ) {
          armedWrites += 1;
          const threw = armedWrites >= 2;
          void report.__ocWrite({ doc, threw });
          if (threw) throw new Error("Storage write unavailable.");
        }
        realSetItem.call(this, key, value);
      };

      window.addEventListener("error", (event) => {
        void report.__ocUncaught({ doc, text: String(event.message) });
      });
      window.addEventListener("unhandledrejection", (event) => {
        void report.__ocUncaught({ doc, text: String(event.reason) });
      });
      document.addEventListener(changeEvent, (event) => {
        const { detail } = event as CustomEvent<Heard["detail"]>;
        void report.__ocHeard({
          cookie: get.call(document) as string,
          detail: {
            permitted: [...detail.permitted],
            restored: detail.restored,
            revoked: [...detail.revoked],
          },
          doc,
        });
      });
    },
    {
      changeEvent: CHANGE_EVENT,
      consentKey: CONSENT_KEY,
      ignoreDeletion: undeletable,
    },
  );
  return { heard, uncaught, writes };
}

/**
 * The visitor accepts all and the script writes its cookie. The visitor
 * reopens the choices, the date moves past the decision's 60 s lifetime
 * without firing any timer, the storage is armed to fail, and the visitor
 * saves the same choice. A correction may reload the tab, so only the first
 * document's reports count.
 */
async function saveAgainAfterExpiry(page: Page, undeletable: boolean) {
  const { heard, uncaught, writes } = await installHarness(page, undeletable);
  // The clock runs on, but the date can jump without firing any timer.
  await page.clock.install();

  const response = await page.goto(ROUTE, { waitUntil: "load" });
  expect(response?.status()).toBe(200);
  await page.getByRole("button", { name: "Accept all" }).click();
  await expect
    .poll(() => page.evaluate(() => document.cookie))
    .toContain(VENDOR_COOKIE);

  // The panel opens before the date jumps: an interaction after the jump can
  // let the drop-in notice the expiry first, and the save then refreshes the
  // decision and never stages the new choice. The reopened panel already
  // shows analytics granted, and the policy has one purpose, so saving it is
  // the same decision as Accept all.
  await page.getByRole("button", { name: "Change my choices" }).click();
  await page.clock.setSystemTime(Date.now() + 61_000);
  await page.evaluate(() =>
    (window as unknown as { __ocArm: () => void }).__ocArm(),
  );
  const beforePress = [...heard];
  const firstDocument = beforePress[0]?.doc;
  expect(firstDocument).toBeDefined();
  // The premise: analytics was announced, and nothing was heard since.
  expect(beforePress.at(-1)?.detail.permitted).toEqual(["analytics"]);

  await page.getByRole("button", { name: "Save choices" }).click();

  const inFirstDocument = () =>
    heard.slice(beforePress.length).filter(({ doc }) => doc === firstDocument);
  await expect.poll(() => inFirstDocument().length).toBeGreaterThan(0);
  // Real time for a second event to show up. A reload may follow, and what a
  // later document hears is not this test's concern.
  await page.waitForTimeout(1_000);

  return {
    afterPress: inFirstDocument(),
    // The guard: the save staged the new choice, which passed, and then
    // failed to activate it. A save that took the refresh path would write
    // once, and the test would fail here instead of passing by accident.
    armedWrites: writes.filter(({ doc }) => doc === firstDocument),
    uncaught: uncaught.filter(({ doc }) => doc === firstDocument),
  };
}

const REVOKED = { permitted: [], restored: false, revoked: ["analytics"] };

test("a purpose whose cookie cannot be deleted is announced revoked once, with the cookie still there, when its new choice fails to store", async ({
  page,
}) => {
  const { afterPress, armedWrites, uncaught } = await saveAgainAfterExpiry(
    page,
    true,
  );

  expect(armedWrites.slice(0, 2).map(({ threw }) => threw)).toEqual([
    false,
    true,
  ]);
  expect(afterPress.map(({ detail }) => detail)).toEqual([REVOKED]);
  // The cookie the correction could not delete is still there when the page
  // hears the change.
  expect(afterPress[0]?.cookie).toContain(VENDOR_COOKIE);
  expect(uncaught).toEqual([]);
});

test("a purpose whose cookie can be deleted is announced revoked once, after the cookie is gone, when its new choice fails to store", async ({
  page,
}) => {
  const { afterPress, armedWrites, uncaught } = await saveAgainAfterExpiry(
    page,
    false,
  );

  expect(armedWrites.slice(0, 2).map(({ threw }) => threw)).toEqual([
    false,
    true,
  ]);
  expect(afterPress.map(({ detail }) => detail)).toEqual([REVOKED]);
  // The drop-in deletes what the script declared before it tells the page.
  expect(afterPress[0]?.cookie).not.toContain("oc_optional_loaded");
  expect(uncaught).toEqual([]);
});
