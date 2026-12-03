import {
  captureDataArray,
  captureDataProperty,
} from "../shared/capture-data-property.js";
import type { AccessPolicyPurpose } from "./resolve-effective-access.js";

/**
 * Regions a site names as opt-out, and the purposes that run there until the
 * visitor objects. Every other region, and a missing or unknown one, stays
 * opt-in.
 *
 * @public
 */
export interface RegionProfileOptions {
  /**
   * The visitor's region as the site's server decided it, for example "US" or
   * "US-CA". A page or response that carries it must stay out of shared
   * caches, or vary by region.
   */
  readonly region?: string;
  /** Regions the site names as opt-out. A country code also covers its subdivisions. */
  readonly optOutRegions: readonly string[];
  /** Purposes that run in those regions until the visitor objects. */
  readonly optOutPurposeIds: readonly string[];
}

function invalidRegionProfile(): never {
  throw new TypeError("Invalid region profile.");
}

/** An ISO 3166 code after ASCII upper-casing only, or undefined. */
function regionCode(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const code = value.replace(/[a-z]/g, (letter) => letter.toUpperCase());
  return /^[A-Z]{2}(-[A-Z0-9]{1,3})?$/.test(code) ? code : undefined;
}

/**
 * Validates a region profile against the policy's purposes and returns the
 * purposes it lets run before a choice for this visitor: the profile's
 * purposes when the visitor's region is listed, otherwise none. A malformed
 * profile throws a TypeError whatever the visitor's region; a visitor region
 * that is missing, not data or not a code is unknown, so opt-in.
 *
 * @internal
 */
export function resolveRegionOptOut(
  profile: unknown,
  purposes: readonly AccessPolicyPurpose[],
): readonly string[] | undefined {
  if (profile === undefined) return undefined;
  // Each list is captured once, as data. A missing, sparse or empty list, an
  // accessor, a duplicate or an entry that does not resolve is malformed.
  const list = <Entry>(
    name: string,
    entry: (value: unknown) => Entry | undefined,
  ): Entry[] => {
    const entries =
      captureDataArray(
        captureDataProperty(profile, name)?.value,
        undefined,
        (value) => entry(value) ?? invalidRegionProfile(),
        invalidRegionProfile,
      ) ?? invalidRegionProfile();
    return entries.length && new Set(entries).size === entries.length
      ? entries
      : invalidRegionProfile();
  };
  const regions = list("optOutRegions", regionCode);
  const known = new Map<unknown, AccessPolicyPurpose>(
    purposes.map((purpose) => [purpose.id, purpose]),
  );
  const optOut = list("optOutPurposeIds", (id) => known.get(id));
  const ids = optOut.map((purpose) => purpose.id);
  if (
    optOut.some((purpose) =>
      purpose.dependsOn.some((dependency) => !ids.includes(dependency)),
    )
  ) {
    invalidRegionProfile();
  }
  const region = regionCode(captureDataProperty(profile, "region")?.value);
  return region !== undefined &&
    regions.some((entry) => entry === region || entry === region.slice(0, 2))
    ? Object.freeze(ids)
    : undefined;
}
