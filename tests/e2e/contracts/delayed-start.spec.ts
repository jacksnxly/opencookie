import { expect, test, type Page } from "@playwright/test";

import { storedDecision } from "../support/decision-storage.js";

// The plain fixture's page for scripts a site delays. It declares two
// analytics scripts with data-oc-start: one waits for the visitor's first
// interaction, the other for the page's load. The server holds the page's
// image back for about 1.5 s, so the load comes well after OpenCookie has
// restored a stored grant. The page exists on the plain-cdn fixture alone.
const ROUTE = "/__delayed-start";
const IMAGE_PATH = "/__delayed-image";
const INTERACTION_SCRIPT = "/analytics.js?resource=interaction";
const LOAD_SCRIPT = "/analytics.js?resource=load";

function privacyButton(page: Page) {
  return page.getByRole("button", { name: "Privacy choices" });
}

/** Every request the page makes for the declared script at `script`. */
function requestsFor(page: Page, script: string): string[] {
  const urls: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith(script)) urls.push(request.url());
  });
  return urls;
}

/** An earlier visit, in its own tab, on which the visitor accepted all. */
async function acceptedEarlier(page: Page): Promise<void> {
  const response = await page.goto(ROUTE, { waitUntil: "load" });
  expect(response?.status()).toBe(200);
  await page.getByRole("button", { name: "Accept all" }).click();
  await expect(privacyButton(page)).toBeVisible();
  expect(JSON.stringify(await storedDecision(page))).toContain("accept-all");
  await page.close();
}

/** The visitor comes back in a new tab, which restores the stored grant. */
async function comeBack(page: Page): Promise<void> {
  const response = await page.goto(ROUTE, { waitUntil: "load" });
  expect(response?.status()).toBe(200);
  await expect(privacyButton(page)).toBeVisible();
  await page.waitForLoadState("networkidle");
}

test('data-oc-start="interaction": a returning visitor\'s script is not requested until the visitor clicks', async ({
  context,
  page,
}) => {
  await acceptedEarlier(page);
  const tab = await context.newPage();
  const interactionScript = requestsFor(tab, INTERACTION_SCRIPT);
  const loadScript = requestsFor(tab, LOAD_SCRIPT);

  await comeBack(tab);

  // The grant is restored: the page's other script, which waits for the
  // load, has run.
  expect(loadScript).toHaveLength(1);
  expect(interactionScript).toEqual([]);

  await tab.getByRole("heading", { level: 1 }).click();

  await expect.poll(() => interactionScript.length).toBe(1);
});

test("data-oc-start=\"load\": a returning visitor's script is requested only after the page's held-back image has loaded", async ({
  context,
  page,
}) => {
  await acceptedEarlier(page);
  const tab = await context.newPage();
  const seen: string[] = [];
  tab.on("requestfinished", (request) => {
    if (new URL(request.url()).pathname === IMAGE_PATH) {
      seen.push("image loaded");
    }
  });
  tab.on("request", (request) => {
    if (request.url().endsWith(LOAD_SCRIPT)) seen.push("script requested");
  });

  await comeBack(tab);

  expect(seen).toEqual(["image loaded", "script requested"]);
});
