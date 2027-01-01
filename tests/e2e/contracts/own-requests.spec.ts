import { expect, test } from "@playwright/test";

test("TEST-OWN-REQUESTS The drop-in makes no requests of its own", async ({
  context,
  page,
  baseURL,
}) => {
  const pageUrl = new URL("/__own-requests", baseURL).href;
  const dropIn = new URL("/__opencookie/auto.iife.js", baseURL).href;
  const analytics =
    "http://tracker.plain-cdn.opencookie.test:4400/analytics.js?resource=own-requests";
  const requests: string[] = [];
  context.on("request", (request) =>
    requests.push(`${request.method()} ${request.url()}`),
  );
  const ownFiles = [`GET ${pageUrl}`, `GET ${dropIn}`];

  await page.goto(pageUrl, { waitUntil: "load" });
  expect(requests, "first navigation").toEqual(ownFiles);

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const panel = page.getByRole("dialog");
  await expect(panel).toBeVisible();
  expect(requests, "opening Settings").toEqual(ownFiles);
  await panel.getByRole("button", { name: "Save choices" }).click();
  await expect(panel).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Privacy choices" }),
  ).toBeVisible();
  expect(requests, "saving choices").toEqual(ownFiles);

  await page.reload({ waitUntil: "load" });
  await expect(
    page.getByRole("button", { name: "Privacy choices" }),
  ).toBeVisible();
  expect(requests, "restoring saved choices").toEqual([
    ...ownFiles,
    ...ownFiles,
  ]);

  // A fresh answer opens the first-visit bar again without adding fixture code.
  await page.evaluate(() => localStorage.removeItem("own-requests"));
  await page.reload({ waitUntil: "load" });
  const resource = page.waitForResponse(analytics);
  await page.getByRole("button", { name: "Accept all" }).click();
  expect((await resource).ok()).toBe(true);
  await expect
    .poll(() => page.evaluate(() => globalThis.__ocAnalyticsLoads ?? 0))
    .toBe(1);
  await expect(
    page.getByRole("button", { name: "Privacy choices" }),
  ).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(1_000);
  expect(requests, "only the declared resource loads after accepting").toEqual([
    ...ownFiles,
    ...ownFiles,
    ...ownFiles,
    `GET ${analytics}`,
  ]);
});
