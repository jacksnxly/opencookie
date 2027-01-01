import { expect, test, type BrowserContext, type Page } from "@playwright/test";

// A site that keeps the visitor's choice in a `__Host-` cookie, as the
// server-side consent recipe advises. The page starts OpenCookie from the
// built ESM with a cookie store named `__Host-opencookie-consent` and
// `secure: true`, and the fixture's server reads the same cookie with
// `createConsentCookieReader`. Another host under the same parent domain, and
// plain-HTTP responses of the page's own host, try to plant a decision under
// that name, as a response header and from script. Browsers must refuse every
// plant, so the page's store and the server's reader see only the decision the
// page itself stored. The pages exist on the plain-cdn fixture alone, and the
// page is served over HTTPS through the e2e proxy.
const KEY = "__Host-opencookie-consent";
const APP = "https://app.plain-cdn.opencookie.test";
const ROUTE = "/__host-prefix";
// Each plant names its origin in its control cookies.
const PLANTS = [
  { label: "https-shop", origin: "https://shop.plain-cdn.opencookie.test" },
  { label: "http-shop", origin: "http://shop.plain-cdn.opencookie.test:4400" },
  { label: "http-app", origin: "http://app.plain-cdn.opencookie.test:4400" },
] as const;

test.use({ ignoreHTTPSErrors: true });

type ServerRead = {
  readonly cookieNames: readonly string[];
  readonly permittedPurposeIds: readonly string[];
  readonly status: string;
};

/** What the fixture's server reads from the Cookie header the page sends. */
async function serverRead(page: Page): Promise<ServerRead> {
  return page.evaluate(async () => {
    const response = await fetch("/__host-prefix/consent", {
      cache: "no-store",
    });
    return (await response.json()) as ServerRead;
  });
}

async function cookiesForApp(context: BrowserContext) {
  return context.cookies(`${APP}/`);
}

/** The app's cookies stored under the key: named, or nameless with a `__Host-` value. */
async function underKey(context: BrowserContext) {
  return (await cookiesForApp(context)).filter(
    ({ name, value }) =>
      name === KEY || (name === "" && value.startsWith("__Host-")),
  );
}

async function decide(page: Page, choice: "Accept all" | "Reject all") {
  await page.goto(`${APP}${ROUTE}`);
  await page.getByRole("button", { name: choice }).click();
  await expect(
    page.getByRole("button", { name: "Privacy choices" }),
  ).toBeVisible();
}

/** The value the page's own store wrote; it must be the only one under the key. */
async function storedValue(context: BrowserContext): Promise<string> {
  const stored = await underKey(context);
  expect(stored.map(({ name }) => name)).toEqual([KEY]);
  return stored[0]?.value ?? "";
}

async function clearCookies(page: Page, context: BrowserContext) {
  await page.goto("about:blank");
  await context.clearCookies();
}

/** Every origin tries to plant `value` under the key, then sets its controls. */
async function plantEverywhere(page: Page, value: string) {
  for (const { label, origin } of PLANTS) {
    await page.goto(
      `${origin}${ROUTE}/plant?label=${label}&value=${encodeURIComponent(value)}`,
    );
    await expect(page.locator("html")).toHaveAttribute("data-planted", "done");
  }
}

test("the page's own __Host- cookie is host-only and secure, and the server reads it", async ({
  context,
  page,
}) => {
  await page.goto(`${APP}${ROUTE}`);
  await expect(page.getByRole("button", { name: "Accept all" })).toBeVisible();
  expect(await serverRead(page)).toEqual({
    cookieNames: [],
    permittedPurposeIds: [],
    status: "first-visit",
  });

  await page.getByRole("button", { name: "Accept all" }).click();
  await expect(
    page.getByRole("button", { name: "Privacy choices" }),
  ).toBeVisible();

  const stored = await underKey(context);
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({
    domain: "app.plain-cdn.opencookie.test",
    name: KEY,
    path: "/",
    secure: true,
  });
  expect(await serverRead(page)).toEqual({
    cookieNames: [KEY],
    permittedPurposeIds: ["analytics"],
    status: "active",
  });
});

test("no other host and no plain-HTTP response can plant a decision under the __Host- key", async ({
  context,
  page,
}) => {
  await decide(page, "Accept all");
  const granted = await storedValue(context);
  await clearCookies(page, context);

  await plantEverywhere(page, granted);

  // Every plant reached the app's jar: its controls, set beside it with the
  // parent Domain, as a header and from script, are there.
  const names = (await cookiesForApp(context)).map(({ name }) => name);
  for (const { label } of PLANTS) {
    expect(names).toContain(`oc_plant_${label}`);
    expect(names).toContain(`oc_plant_script_${label}`);
  }
  expect(await underKey(context)).toEqual([]);

  await page.goto(`${APP}${ROUTE}`);
  await expect(page.getByRole("button", { name: "Accept all" })).toBeVisible();
  const read = await serverRead(page);
  expect(read.status).toBe("first-visit");
  expect(read.permittedPurposeIds).toEqual([]);
  expect(read.cookieNames).not.toContain(KEY);
});

test("plants leave the page's own decision the only one the store and the server read", async ({
  context,
  page,
}) => {
  await decide(page, "Accept all");
  const granted = await storedValue(context);
  await clearCookies(page, context);
  await decide(page, "Reject all");
  const rejected = await storedValue(context);

  await plantEverywhere(page, granted);

  expect(await storedValue(context)).toBe(rejected);
  await page.goto(`${APP}${ROUTE}`);
  await expect(
    page.getByRole("button", { name: "Privacy choices" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Accept all" })).toBeHidden();
  const read = await serverRead(page);
  expect(read.status).toBe("active");
  expect(read.permittedPurposeIds).toEqual([]);
  expect(read.cookieNames.filter((name) => name === KEY)).toHaveLength(1);
});

// This HTTPS route loads the built drop-in with the default Web Storage port.
test("a refusal cookie survives a later local grant and applies again after eviction", async ({
  page,
  context,
}) => {
  const fallback = "__Host-opencookie-refusal.opencookie.consent";
  const cookie = async () =>
    (await cookiesForApp(context)).find((item) => item.name === fallback);
  await page.goto(APP + "/__ads-data-redaction");
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key === "opencookie.consent")
        throw new DOMException("Full", "QuotaExceededError");
      write.call(this, key, value);
    };
  });
  await page.getByRole("button", { name: "Reject all" }).click();
  await expect.poll(cookie).toMatchObject({ secure: true, path: "/" });
  const refusal = await cookie();
  expect(decodeURIComponent(refusal?.value ?? "")).toContain('"reject-all"');
  await page.reload();
  const choices = page.getByRole("button", { name: "Privacy choices" });
  const advertising = page.getByRole("checkbox", { name: "Advertising" });
  await choices.click();
  await expect(advertising).not.toBeChecked();
  await advertising.check();
  await page.getByRole("button", { name: "Save choices" }).click();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("opencookie.consent")))
    .toContain('"advertising":"granted"');
  await page.reload();
  await choices.click();
  await expect(advertising).toBeChecked();
  expect(await cookie()).toEqual(refusal);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await choices.click();
  await expect(advertising).toBeVisible();
  await expect(advertising).not.toBeChecked();
  expect(
    await page.evaluate(() => localStorage.getItem("opencookie.consent")),
  ).toBeNull();
  expect(await cookie()).toEqual(refusal);
});
