import { describe, expect, it } from "vitest";

import { createAutoOpenCookieFactory } from "../auto.js";
import { createSequentialIdGenerator } from "./auto-product-test-fixtures.test-helper.js";

// In a region the profile lists as opt-out, the drop-in's decision cookie
// lives 400 days, the most browsers keep a cookie, or the consent duration
// when that is longer, so an expired objection is still read and asked about.
// Elsewhere it lives for the consent duration, as before. It always carries a
// Max-Age, so it never ends with the browser session.

const DAY = 86_400_000;
const COOKIE_KEY = "opencookie-consent";

/** The cookie writes of one Reject all, over a jar that keeps the last one. */
async function cookieWrites(consentDurationMs: number, region?: string) {
  const writes: string[] = [];
  let jar = "";
  const client = createAutoOpenCookieFactory({ consentDurationMs }).create({
    idGenerator: createSequentialIdGenerator(),
    now: () => 1_700_000_000_000,
    persistence: {
      hostname: "example.com",
      kind: "cookie",
      read: () => jar,
      secure: true,
      write: (serializedCookie: string) => {
        writes.push(serializedCookie);
        const [pair = ""] = serializedCookie.split(";");
        jar = pair.endsWith("=") ? "" : pair;
      },
    },
    ...(region === undefined
      ? {}
      : {
          regionProfile: {
            optOutPurposeIds: ["analytics"],
            optOutRegions: ["US"],
            region,
          },
        }),
  });
  await client.initialize();
  await client.rejectAll();
  return writes.filter((write) => write.startsWith(`${COOKIE_KEY}=`));
}

describe("the drop-in's decision cookie after Reject all", () => {
  it.each([
    ["400 days in a listed opt-out region", 180 * DAY, "US-CA", 34_560_000],
    [
      "for a consent duration longer than 400 days in a listed opt-out region",
      450 * DAY,
      "US-CA",
      38_880_000,
    ],
    [
      "for the consent duration in a region the profile does not list",
      180 * DAY,
      "DE",
      15_552_000,
    ],
    [
      "for the consent duration without a region profile",
      180 * DAY,
      undefined,
      15_552_000,
    ],
  ] as const)("lives %s", async (_, consentDurationMs, region, maxAge) => {
    const writes = await cookieWrites(consentDurationMs, region);

    expect(writes.length).toBeGreaterThan(0);
    for (const write of writes) {
      expect(write).toMatch(
        new RegExp(`; Max-Age=${String(maxAge)}(;|$)`, "u"),
      );
    }
  });
});
