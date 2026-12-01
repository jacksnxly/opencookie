import {
  expandCategorySelection,
  resolvePolicyText,
  resolvePurposeDependencies,
  resolvePurposeSelection,
} from "@opencookie-dev/core/domain";

import {
  assertBannerLinks,
  chooseCopy,
  launcherReplacement,
  MOUNT_DOCUMENT_REQUIRED,
  mountOpenCookieHost,
  type MountedOpenCookie,
  type VanillaOpenCookieMountOptions,
} from "./mount.js";
import { projectPolicyPresentation } from "./policy-presentation.js";
import { resolveDocument } from "./runtime-guards.js";

export { OPENCOOKIE_CHANGE_EVENT, VANILLA_COPY_EN } from "./mount.js";
export type {
  MountedOpenCookie,
  OpenCookieChangeDetail,
  VanillaOpenCookieCopy,
  VanillaOpenCookieLink,
  VanillaOpenCookieMountOptions,
} from "./mount.js";

/**
 * Mounts the no-framework OpenCookie interface. Importing this module has no
 * browser side effects, so it remains safe in SSR entry points.
 *
 * @public
 */
export function mountOpenCookie(
  options: VanillaOpenCookieMountOptions,
): MountedOpenCookie {
  assertBannerLinks(options.links);
  const document = resolveDocument(options.document, MOUNT_DOCUMENT_REQUIRED);
  // The caller's own object goes to the host, not a copy or a wrapper of it,
  // so the options a class holds as getters or in #private fields, and those
  // an object inherits, are read through it. The host takes the copy and the
  // document from the last argument instead.
  const asGiven: Omit<VanillaOpenCookieMountOptions, "copy"> = options;
  return mountOpenCookieHost(
    asGiven,
    (policy, purposeId) =>
      resolvePurposeDependencies(policy, { [purposeId]: "granted" }),
    resolvePurposeSelection,
    expandCategorySelection,
    projectPolicyPresentation,
    undefined,
    undefined,
    resolvePolicyText,
    launcherReplacement(options.launcher),
    // A client the site creates feeds no reconcile effects.
    undefined,
    // The copy for the page's language, chosen before anything is inserted.
    { copy: chooseCopy(options.copy, document), document },
  );
}
