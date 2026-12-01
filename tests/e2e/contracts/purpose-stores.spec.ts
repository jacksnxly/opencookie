import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { storedDecision } from "../support/decision-storage.js";

// The plain fixture's page for a vendor the site starts from its own code. It
// imports the built vanilla ESM and calls bootstrapOpenCookie with
// purposeStores: { analytics: ["cookie:oc_vendor_*", "local:oc_vendor_*"] }.
// Its stand-in vendor starts once opencookie:change permits analytics and
// writes a host-only cookie, a cookie on the parent domain and a
// localStorage key. Only the plain-cdn projects run this file.
const ROUTE = "/__purpose-stores";
const HOST = "app.plain-cdn.opencookie.test";
const PARENT_DOMAIN = "plain-cdn.opencookie.test";
const VENDOR_PREFIX = "oc_vendor_";
const HOST_COOKIE = "oc_vendor_host";
const PARENT_COOKIE = "oc_vendor_parent";
const VENDOR_KEY = "oc_vendor_local";
const LOG_KEY = "oc-announcements";

/** What a listener saw when OpenCookie announced a change. */
interface Announcement {
  /** The vendor's cookie names the page could read. */
  readonly cookies: readonly string[];
  /** Whether the vendor's localStorage key was there. */
  readonly key: boolean;
  /** The page load of the tab, from 1. */
  readonly load: number;
  readonly permitted: readonly string[];
  readonly restored: boolean;
  readonly revoked: readonly string[];
}

function announcement(
  load: number,
  change: Pick<Announcement, "permitted" | "restored" | "revoked">,
  vendor: "gone" | "present",
): Announcement {
  return {
    cookies: vendor === "gone" ? [] : [HOST_COOKIE, PARENT_COOKIE],
    key: vendor === "present",
    load,
    ...change,
  };
}

// Records each opencookie:change with the vendor storage the page can see at
// that moment. It is added before the page's own scripts run, so it hears
// each change before the stand-in vendor does, and sessionStorage keeps the
// record across reloads.
async function recordAnnouncements(page: Page): Promise<void> {
  await page.addInitScript(
    ({ host, key, log, prefix }) => {
      if (location.hostname !== host) return;
      const loads = `${log}:loads`;
      const load = Number(sessionStorage.getItem(loads) ?? "0") + 1;
      sessionStorage.setItem(loads, String(load));
      document.addEventListener("opencookie:change", (event) => {
        const { permitted, restored, revoked } = (
          event as CustomEvent<{
            permitted: string[];
            restored: boolean;
            revoked: string[];
          }>
        ).detail;
        const entries = JSON.parse(
          sessionStorage.getItem(log) ?? "[]",
        ) as unknown[];
        entries.push({
          cookies: document.cookie
            .split(";")
            .map((pair) => pair.split("=")[0]?.trim() ?? "")
            .filter((name) => name.startsWith(prefix))
            .sort(),
          key: localStorage.getItem(key) !== null,
          load,
          permitted: [...permitted],
          restored,
          revoked: [...revoked],
        });
        sessionStorage.setItem(log, JSON.stringify(entries));
      });
    },
    { host: HOST, key: VENDOR_KEY, log: LOG_KEY, prefix: VENDOR_PREFIX },
  );
}

function announcements(page: Page): Promise<Announcement[]> {
  return page.evaluate(
    (log) => JSON.parse(sessionStorage.getItem(log) ?? "[]") as Announcement[],
    LOG_KEY,
  );
}

async function announcementsOfLoad(
  page: Page,
  load: number,
): Promise<Announcement[]> {
  return (await announcements(page)).filter((entry) => entry.load === load);
}

/** The vendor's cookies in the browser's own jar, as name=value@domain. */
async function vendorCookies(context: BrowserContext): Promise<string[]> {
  return (await context.cookies())
    .filter(({ name }) => name.startsWith(VENDOR_PREFIX))
    .map(({ domain, name, value }) => `${name}=${value}@${domain}`)
    .sort();
}

/** The host-only cookie and the parent-domain cookie, holding `value`. */
function vendorJar(value: string): string[] {
  return [
    `${HOST_COOKIE}=${value}@${HOST}`,
    `${PARENT_COOKIE}=${value}@.${PARENT_DOMAIN}`,
  ];
}

function vendorKey(page: Page): Promise<string | null> {
  return page.evaluate((key) => localStorage.getItem(key), VENDOR_KEY);
}

/** OpenCookie's own stored decision as JSON text, "null" while it has none. */
async function storedDecisionText(page: Page): Promise<string> {
  return JSON.stringify(await storedDecision(page));
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

function privacyButton(page: Page) {
  return page.getByRole("button", { name: "Privacy choices" });
}

async function openFirstVisit(page: Page): Promise<void> {
  const response = await page.goto(ROUTE, { waitUntil: "networkidle" });
  expect(response?.status()).toBe(200);
  await expect(page.locator(".oc-bar")).toBeVisible();
}

async function reload(page: Page): Promise<void> {
  await page.reload({ waitUntil: "networkidle" });
  await expect(privacyButton(page)).toBeVisible();
}

test("purposeStores deletes a vendor's cookies and key left from before a first visit", async ({
  context,
  page,
}) => {
  const errors = collectErrors(page);
  await recordAnnouncements(page);
  await context.addCookies([
    { domain: HOST, name: HOST_COOKIE, path: "/", value: "seeded" },
    {
      domain: `.${PARENT_DOMAIN}`,
      name: PARENT_COOKIE,
      path: "/",
      value: "seeded",
    },
    { domain: HOST, name: "site_cart", path: "/", value: "kept" },
  ]);
  await page.addInitScript(
    ({ host, key }) => {
      if (location.hostname !== host) return;
      localStorage.setItem(key, "seeded");
      localStorage.setItem("site_cart", "kept");
    },
    { host: HOST, key: VENDOR_KEY },
  );
  expect(await vendorCookies(context)).toEqual(vendorJar("seeded"));

  await openFirstVisit(page);

  // The first visit is announced once the load has deleted them.
  await expect
    .poll(() => announcements(page))
    .toEqual([
      announcement(1, { permitted: [], restored: true, revoked: [] }, "gone"),
    ]);
  await expect.poll(() => vendorCookies(context)).toEqual([]);
  expect(await vendorKey(page)).toBeNull();
  // Only declared names go, and OpenCookie stores no decision of its own.
  expect(
    (await context.cookies()).filter(({ name }) => name === "site_cart"),
  ).toMatchObject([{ domain: HOST, value: "kept" }]);
  expect(await page.evaluate(() => localStorage.getItem("site_cart"))).toBe(
    "kept",
  );
  expect(await storedDecisionText(page)).toBe("null");
  expect(errors).toEqual([]);
});

test("purposeStores keeps a permitted vendor's cookies and key across a reload", async ({
  context,
  page,
}) => {
  const errors = collectErrors(page);
  await recordAnnouncements(page);
  await openFirstVisit(page);
  await page.getByRole("button", { name: "Accept all" }).click();
  await expect(privacyButton(page)).toBeVisible();
  await expect.poll(() => vendorCookies(context)).toEqual(vendorJar("vendor"));
  expect(await vendorKey(page)).toBe("vendor");
  expect(await storedDecisionText(page)).toContain('"method":"accept-all"');

  await reload(page);

  // The restored grant is announced with them still there, before the
  // stand-in vendor starts again.
  await expect
    .poll(() => announcementsOfLoad(page, 2))
    .toEqual([
      announcement(
        2,
        { permitted: ["analytics"], restored: true, revoked: [] },
        "present",
      ),
    ]);
  expect(await vendorCookies(context)).toEqual(vendorJar("vendor"));
  expect(await vendorKey(page)).toBe("vendor");
  expect(errors).toEqual([]);
});

test("purposeStores deletes a vendor's cookies and key before a withdrawal is announced", async ({
  context,
  page,
}) => {
  const errors = collectErrors(page);
  await recordAnnouncements(page);
  await openFirstVisit(page);
  await page.getByRole("button", { name: "Accept all" }).click();
  await expect(privacyButton(page)).toBeVisible();
  await expect.poll(() => vendorCookies(context)).toEqual(vendorJar("vendor"));
  expect(await vendorKey(page)).toBe("vendor");

  await privacyButton(page).click();
  await page.getByRole("button", { name: "Withdraw consent" }).click();

  // The listener that hears analytics revoked finds them already gone.
  await expect
    .poll(async () =>
      (await announcements(page)).filter(({ revoked }) =>
        revoked.includes("analytics"),
      ),
    )
    .toEqual([
      announcement(
        1,
        { permitted: [], restored: false, revoked: ["analytics"] },
        "gone",
      ),
    ]);
  await expect
    .poll(() => storedDecisionText(page))
    .toContain('"method":"withdrawal"');
  await expect.poll(() => vendorCookies(context)).toEqual([]);
  expect(await vendorKey(page)).toBeNull();

  await reload(page);

  await expect
    .poll(() => announcementsOfLoad(page, 2))
    .toEqual([
      announcement(2, { permitted: [], restored: true, revoked: [] }, "gone"),
    ]);
  expect(await vendorCookies(context)).toEqual([]);
  expect(await vendorKey(page)).toBeNull();
  expect(await storedDecisionText(page)).toContain('"method":"withdrawal"');
  expect(errors).toEqual([]);
});

test("purposeStores deletes on the next load what a vendor wrote after Reject all", async ({
  context,
  page,
}) => {
  const errors = collectErrors(page);
  await recordAnnouncements(page);
  await openFirstVisit(page);
  await page.getByRole("button", { name: "Reject all" }).click();
  await expect(privacyButton(page)).toBeVisible();
  await expect
    .poll(() => storedDecisionText(page))
    .toContain('"method":"reject-all"');

  // A stray write while analytics stays off, which nothing announces.
  await page.evaluate(
    ({ hostCookie, key, parentCookie, parentDomain }) => {
      document.cookie = `${hostCookie}=stray; Path=/; SameSite=Lax`;
      document.cookie = `${parentCookie}=stray; Path=/; Domain=${parentDomain}; SameSite=Lax`;
      localStorage.setItem(key, "stray");
    },
    {
      hostCookie: HOST_COOKIE,
      key: VENDOR_KEY,
      parentCookie: PARENT_COOKIE,
      parentDomain: PARENT_DOMAIN,
    },
  );
  await expect.poll(() => vendorCookies(context)).toEqual(vendorJar("stray"));
  expect(await vendorKey(page)).toBe("stray");

  await reload(page);

  await expect
    .poll(() => announcementsOfLoad(page, 2))
    .toEqual([
      announcement(2, { permitted: [], restored: true, revoked: [] }, "gone"),
    ]);
  await expect.poll(() => vendorCookies(context)).toEqual([]);
  expect(await vendorKey(page)).toBeNull();
  expect(await storedDecisionText(page)).toContain('"method":"reject-all"');
  expect(errors).toEqual([]);
});
