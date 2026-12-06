import { expect, test, type Page } from "@playwright/test";

// The plain fixture's page for Consent Mode ads data redaction. Before the
// drop-in, the page installs Google's snippet on a real dataLayer. The
// drop-in is in advanced mode, maps one blocked advertising script to
// ad_storage, and sets data-oc-google-ads-data-redaction="true". The page
// exists on the plain-cdn fixture alone.
const ROUTE = "/__ads-data-redaction";

const DENIED = {
  ad_personalization: "denied",
  ad_storage: "denied",
  ad_user_data: "denied",
  analytics_storage: "denied",
};
const DEFAULT = ["consent", "default", DENIED];
const SET = ["set", "ads_data_redaction", true];
const UPDATE = [
  "consent",
  "update",
  {
    ad_personalization: "denied",
    ad_storage: "granted",
    ad_user_data: "denied",
    analytics_storage: "denied",
  },
];

/** Each dataLayer entry as a real array. Google's snippet pushes `arguments`. */
function dataLayer(page: Page): Promise<unknown[][]> {
  return page.evaluate(() => {
    const layer = (
      globalThis as { dataLayer?: ReadonlyArray<ArrayLike<unknown>> }
    ).dataLayer;
    if (layer === undefined) return [];
    return layer.map((entry) => Array.from(entry));
  });
}

test("the drop-in sends ads data redaction between the denied default and the consent update", async ({
  page,
}) => {
  const response = await page.goto(ROUTE, { waitUntil: "load" });
  expect(response?.status()).toBe(200);
  await expect(page.locator(".oc-bar")).toBeVisible();
  expect(await dataLayer(page)).toEqual([DEFAULT, SET]);

  await page.getByRole("button", { name: "Accept all" }).click();
  await expect.poll(async () => (await dataLayer(page)).length).toBe(3);
  expect(await dataLayer(page)).toEqual([DEFAULT, SET, UPDATE]);

  await page.reload({ waitUntil: "load" });
  await expect.poll(async () => (await dataLayer(page)).length).toBe(3);
  expect(await dataLayer(page)).toEqual([DEFAULT, SET, UPDATE]);
});
