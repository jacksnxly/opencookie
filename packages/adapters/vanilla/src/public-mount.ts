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
  type VanillaOpenCookieHostOptions,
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
  return mountOpenCookieHost(
    // The copy for the page's language, chosen before anything is inserted,
    // and the resolved document, on an object whose prototype is the
    // caller's options. Not a spread: a spread drops the options a class
    // holds as getters and those an object inherits.
    Object.create(options, {
      copy: { value: chooseCopy(options.copy, document) },
      document: { value: document },
    }) as VanillaOpenCookieHostOptions,
    (policy, purposeId) =>
      resolvePurposeDependencies(policy, { [purposeId]: "granted" }),
    resolvePurposeSelection,
    expandCategorySelection,
    projectPolicyPresentation,
    undefined,
    undefined,
    resolvePolicyText,
    launcherReplacement(options.launcher),
  );
}
