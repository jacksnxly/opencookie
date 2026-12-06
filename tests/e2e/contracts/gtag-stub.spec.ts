import { expect, test, type Page } from "@playwright/test";

// The plain fixture's page for a drop-in that finds no gtag. The drop-in runs
// in <head> with advanced Consent Mode and maps one blocked advertising
// script to ad_storage. A stand-in for Google's gtag.js loads right after it,
// and the site's own Google snippet, which defines gtag, after that. The page
// exists on the plain-cdn fixture alone.
const ROUTE = "/__gtag-stub";

const DENIED = {
  ad_personalization: "denied",
  ad_storage: "denied",
  ad_user_data: "denied",
  analytics_storage: "denied",
};
const DEFAULT = ["consent", "default", DENIED];
const CONFIG = ["config", "G-TEST"];
const UPDATE = ["consent", "update", { ...DENIED, ad_storage: "granted" }];

/** The gtag calls the stand-in for gtag.js has read, in order. */
function googleTag(page: Page): Promise<unknown[][]> {
  return page.evaluate(
    () =>
      (globalThis as { __googleTag?: { commands: unknown[][] } }).__googleTag
        ?.commands ?? [],
  );
}

test("a Google tag loaded after the drop-in finds the denied default first on a page without gtag", async ({
  page,
}) => {
  const response = await page.goto(ROUTE, { waitUntil: "load" });
  expect(response?.status()).toBe(200);
  await expect(page.locator(".oc-bar")).toBeVisible();
  expect(await googleTag(page)).toEqual([DEFAULT, CONFIG]);

  await page.getByRole("button", { name: "Accept all" }).click();
  await expect.poll(async () => (await googleTag(page)).length).toBe(3);
  expect(await googleTag(page)).toEqual([DEFAULT, CONFIG, UPDATE]);

  await page.reload({ waitUntil: "load" });
  await expect.poll(async () => (await googleTag(page)).length).toBe(3);
  expect(await googleTag(page)).toEqual([DEFAULT, CONFIG, UPDATE]);
});
