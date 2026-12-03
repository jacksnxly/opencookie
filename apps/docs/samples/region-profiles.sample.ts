import { createDemoOptions } from "./_support.js";

// docs:consumer-path: src/create-regional-client.ts
// docs:display:start
import {
  createOpenCookie,
  type OpenCookieOptions,
  type RegionProfileOptions,
} from "@opencookie-dev/core";
import {
  resolveGpcRestrictions,
  resolveGpcSignal,
} from "@opencookie-dev/core/domain";

// `region` is the visitor's region as the site's server decided it, for
// example "US-CA", or "" when it does not know. OpenCookie never looks it up.
// `secGpc` is the request's Sec-GPC header.
export function createRegionalClient(
  options: OpenCookieOptions,
  request: { id: string; region: string; secGpc: string | undefined },
) {
  // Purposes that run in the listed regions until the visitor objects or
  // sends Global Privacy Control.
  const optOutPurposeIds = ["analytics"];
  const regionProfile: RegionProfileOptions = {
    region: request.region,
    // Regions the site names as opt-out.
    optOutRegions: ["US"],
    optOutPurposeIds,
  };
  // The signal must restrict each of the profile's purposes.
  const privacyRestrictions = resolveGpcRestrictions({
    resolution: resolveGpcSignal({
      navigationId: request.id,
      observations: [
        {
          navigationId: request.id,
          observedAtMs: Date.now(),
          source: "server",
          value: request.secGpc === "1" ? "enabled" : "absent",
        },
      ],
    }),
    whenEnabled: { purposeIds: optOutPurposeIds },
  });
  return createOpenCookie({ ...options, privacyRestrictions, regionProfile });
}
// docs:display:end

export async function run(): Promise<void> {
  const listed = createRegionalClient(createDemoOptions(), {
    id: "request-1",
    region: "US-CA",
    secGpc: undefined,
  });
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

  const withGpc = createRegionalClient(createDemoOptions(), {
    id: "request-2",
    region: "US-CA",
    secGpc: "1",
  });
  await withGpc.initialize();
  if (withGpc.getSnapshot().runtime.permittedPurposeIds.length !== 0) {
    throw new Error("Global Privacy Control must stop the opt-out default.");
  }

  for (const region of ["DE", ""]) {
    const optIn = createRegionalClient(createDemoOptions(), {
      id: "request-3",
      region,
      secGpc: undefined,
    });
    await optIn.initialize();
    if (optIn.getSnapshot().runtime.permittedPurposeIds.length !== 0) {
      throw new Error(
        `A visitor in ${region || "an unknown region"} must stay opt-in.`,
      );
    }
  }
}
