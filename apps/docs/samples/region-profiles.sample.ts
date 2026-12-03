import { createDemoOptions } from "./_support.js";

// docs:consumer-path: src/create-regional-client.ts
// docs:display:start
import {
  createOpenCookie,
  type OpenCookieOptions,
  type RegionProfileOptions,
} from "@opencookie-dev/core";

// `region` is the visitor's region as the site's server decided it, for
// example "US-CA", or "" when it does not know. OpenCookie never looks it up.
export function createRegionalClient(
  options: OpenCookieOptions,
  region: string,
) {
  const regionProfile: RegionProfileOptions = {
    region,
    // Regions the site names as opt-out.
    optOutRegions: ["US"],
    // Purposes that run in those regions until the visitor objects.
    optOutPurposeIds: ["analytics"],
  };
  return createOpenCookie({ ...options, regionProfile });
}
// docs:display:end

export async function run(): Promise<void> {
  const listed = createRegionalClient(createDemoOptions(), "US-CA");
  await listed.initialize();
  const atDefault = listed.getSnapshot();
  if (
    atDefault.runtime.permittedPurposeIds.join(",") !== "analytics" ||
    atDefault.record !== undefined
  ) {
    throw new Error(
      "A listed region must run the named purpose and store nothing.",
    );
  }

  await listed.rejectAll();
  const objected = listed.getSnapshot();
  if (
    objected.runtime.permittedPurposeIds.length !== 0 ||
    objected.record?.method !== "reject-all"
  ) {
    throw new Error("Reject all must store the objection and block it.");
  }

  for (const region of ["DE", ""]) {
    const optIn = createRegionalClient(createDemoOptions(), region);
    await optIn.initialize();
    if (optIn.getSnapshot().runtime.permittedPurposeIds.length !== 0) {
      throw new Error(
        `A visitor in ${region || "an unknown region"} must stay opt-in.`,
      );
    }
  }
}
