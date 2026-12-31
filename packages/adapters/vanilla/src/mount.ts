import type { OpenCookie, OpenCookieSnapshot } from "@opencookie-dev/core";
import type { PolicyText } from "@opencookie-dev/core/domain";

import { resolveDocument } from "./runtime-guards.js";
import { deleteStores, parsePurposeStores } from "./storage-cleanup.js";

/**
 * The banner's text in one language.
 *
 * @public
 */
export interface VanillaOpenCookieCopy {
  readonly acceptAll: string;
  readonly close: string;
  readonly description: string;
  readonly dismiss: string;
  readonly eyebrow: string;
  /**
   * Starts the alert a save shows when it keeps purposes off because the
   * page's start could not read the stored choice; the names of those
   * purposes follow it. A copy without it shows the English text.
   */
  readonly keptOff?: string;
  /** The BCP 47 language of this copy, which the interface declares. */
  readonly lang: string;
  readonly manage: string;
  readonly notControlled: string;
  readonly open: string;
  readonly retryPersistence: string;
  readonly rejectAll: string;
  readonly requires: string;
  readonly restricted: string;
  readonly save: string;
  readonly persistenceFailure: string;
  readonly title: string;
  readonly withdrawConsent: string;
}

/**
 * A link the banner shows, such as the privacy notice or the imprint.
 *
 * @public
 */
export interface VanillaOpenCookieLink {
  readonly href: string;
  readonly label: string;
}

/** @public */
export interface VanillaOpenCookieMountOptions {
  readonly client: OpenCookie;
  /**
   * The banner's text. One copy shows as given, with English for any text it
   * leaves out. A list of complete copies shows the one for the page's
   * `<html lang>`, read once when OpenCookie starts: the copy whose `lang` is
   * that tag ignoring case, else the tag without its last subtag, down to its
   * primary language, so a page in `de-AT` shows `de`; else the first copy.
   * A list is refused before anything is shown when it is empty, a copy
   * leaves out or blanks a text, a `lang` is not a language tag, or two
   * copies share a language.
   */
  readonly copy?:
    Partial<VanillaOpenCookieCopy> | readonly VanillaOpenCookieCopy[];
  readonly document?: Document;
  /**
   * Whether the floating button that reopens the choices is shown once a
   * decision is stored. `false` leaves it out while the page carries its own
   * `data-oc-open-preferences` entry point, and moves focus there instead. A
   * page without one still shows it, so the choices stay reachable. While the
   * banner is hidden, removing the last such element brings the button back,
   * and putting one back removes it.
   *
   * @defaultValue `true`
   */
  readonly launcher?: boolean;
  /** Links shown in the banner, in the given order. */
  readonly links?: readonly VanillaOpenCookieLink[];
  readonly nonce?: string;
  readonly onError?: (error: unknown) => void;
  /**
   * The cookies and Web Storage entries each purpose's vendors write, as
   * `data-oc-stores` tokens without a `purpose=` prefix, keyed by purpose:
   * `{ analytics: ["cookie:ph_*_posthog"] }`. Whenever a purpose is not
   * permitted, its stores are deleted before `opencookie:change` reports it.
   * A name that could match OpenCookie's own stored decision, such as one
   * starting with `opencookie`, is refused.
   */
  readonly purposeStores?: Readonly<Record<string, readonly string[]>>;
}

/**
 * The shared host's options: a mount's, with one copy chosen, and what only a
 * binding's runtime passes. `mountOpenCookie` hands over the caller's own
 * object instead, whose `copy` may still be a list, and passes the copy it
 * chose as the host's last argument; the host then never reads `copy` here.
 *
 * @internal
 */
export type VanillaOpenCookieHostOptions = {
  readonly [
    Name in keyof Omit<VanillaOpenCookieMountOptions, "client" | "copy">
  ]: VanillaOpenCookieMountOptions[Name] | undefined;
} & {
  readonly client: OpenCookie;
  readonly copy?: Partial<VanillaOpenCookieCopy> | undefined;
  /**
   * A cookie name or Web Storage key the `purposeStores` pass never deletes,
   * such as a key the client's own store keeps its decision under.
   */
  readonly keepStorageName?: ((name: string) => boolean) | undefined;
};

/** Why `mountOpenCookie` cannot run without a document. @internal */
export const MOUNT_DOCUMENT_REQUIRED =
  "mountOpenCookie requires a browser Document. Pass document when using an isolated DOM.";

/**
 * Finds the page's own entry point, which replaces the launcher under
 * `launcher: false`. Only the programmatic entry points pass it, so the
 * drop-in, which has no such option, does not carry it. @internal
 */
export type VanillaOwnEntryPoint = (document: Document) => HTMLElement | null;

/** The page's own entry point for a `launcher` option. @internal */
export function launcherReplacement(
  launcher: boolean | undefined,
): VanillaOwnEntryPoint | undefined {
  return launcher === false
    ? (document) =>
        document.querySelector<HTMLElement>("[data-oc-open-preferences]")
    : undefined;
}

/** @public */
export interface MountedOpenCookie {
  readonly destroy: () => void;
  readonly ready: Promise<void>;
}

/**
 * The event every entry point dispatches on `document` with what the visitor
 * now permits, for bridges to vendors OpenCookie does not load itself.
 *
 * @public
 */
export const OPENCOOKIE_CHANGE_EVENT = "opencookie:change";

/**
 * The detail of an {@link OPENCOOKIE_CHANGE_EVENT} event.
 *
 * @public
 */
export interface OpenCookieChangeDetail {
  /** The optional purposes the visitor permits now, in policy order. */
  readonly permitted: readonly string[];
  /** True only for the first event, which reports the restored decision. */
  readonly restored: boolean;
  /** The purposes permitted before this change and not now. */
  readonly revoked: readonly string[];
}

/** Core-owned purpose closure used by the shared browser host. @internal */
export type VanillaPurposeDependencyResolver = (
  policy: OpenCookieSnapshot["policySnapshot"]["policy"],
  purposeId: string,
) => readonly string[];

/** Core-owned category expansion used by the shared browser host. @internal */
export type VanillaCategorySelectionResolver = (
  policy: OpenCookieSnapshot["policySnapshot"]["policy"],
  categoryIds: readonly string[],
) => readonly string[];

/** Core-owned batch purpose closure used for a category choice. @internal */
export type VanillaCategoryDependencyResolver = (
  policy: OpenCookieSnapshot["policySnapshot"]["policy"],
  purposeIds: readonly string[],
  mode: "complete" | "supported",
) => readonly string[];

/** Domain-owned grouping projected as identifiers for the shared host. @internal */
export interface VanillaPolicyPresentationSection {
  readonly categoryId: string | null;
  readonly checked: boolean;
  readonly indeterminate: boolean;
  readonly purposeIds: readonly string[];
}

/** Domain-owned section projection used by the shared browser host. @internal */
export type VanillaPolicyPresentationResolver = (
  policy: OpenCookieSnapshot["policySnapshot"]["policy"],
  selectedPurposeIds: ReadonlySet<string>,
) => readonly VanillaPolicyPresentationSection[];

/** Domain-owned text for the page's language, used by the shared host. @internal */
export type VanillaPolicyTextResolver = (
  policy: OpenCookieSnapshot["policySnapshot"]["policy"],
  locale: string,
) => PolicyText;

/**
 * Hands the shared host every reconcile effect of a client its entry point
 * created. @internal
 */
export type VanillaReconcileFeed = (
  listener: (effect: { readonly transitionId: string }) => void,
) => void;

const DEFAULT_COPY: Required<VanillaOpenCookieCopy> = Object.freeze({
  lang: "en",
  acceptAll: "Accept all",
  close: "Close preferences",
  description:
    "Choose which optional purposes you allow. You can change your decision at any time.",
  dismiss: "Close",
  eyebrow: "Privacy preferences",
  keptOff: "Saved. This page could not check your earlier choice. Off for now:",
  manage: "Settings",
  notControlled: "Not controlled by these choices",
  open: "Privacy choices",
  retryPersistence: "Try saving again",
  rejectAll: "Reject all",
  requires: "Requires",
  restricted: "Blocked by your browser's privacy signal.",
  save: "Save choices",
  persistenceFailure:
    "We could not save your choice. No additional optional services were enabled. We may ask you again on your next visit.",
  title: "Your choices, clearly.",
  withdrawConsent: "Withdraw consent",
});

/**
 * English visitor copy for the banner and preferences surface, which it shows
 * when a site passes no copy.
 *
 * It keeps "Accept all" and "Reject all" equally short and equally direct so
 * neither choice is the easier one to read.
 *
 * Pass it in a list with the copies for the site's other languages, such as
 * `[VANILLA_COPY_EN, VANILLA_COPY_DE]`, and pages in English show it.
 *
 * @public
 */
export const VANILLA_COPY_EN: Required<VanillaOpenCookieCopy> = DEFAULT_COPY;

/**
 * The copy with the defaults filled in. A locale usually arrives as JSON,
 * where a missing string is null rather than an absent key. Spreading it would
 * overwrite the default and paint a coerced "null" into a control, so only
 * usable strings override. @internal
 */
export function resolveCopy(
  copy: Partial<VanillaOpenCookieCopy> | undefined,
): VanillaOpenCookieCopy {
  return {
    ...DEFAULT_COPY,
    ...Object.fromEntries(
      Object.entries(copy ?? {}).filter(
        ([, value]) => typeof value === "string" && value.trim(),
      ),
    ),
  };
}

/**
 * An own data property of an object the site passed. A proxy that throws, or
 * a getter, gives nothing, so what is checked is what is used.
 */
function ownDataField(source: object, field: string): unknown {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(source, field);
    if (descriptor !== undefined && "value" in descriptor) {
      return descriptor.value;
    }
  } catch {
    // A proxy that throws, or a getter, is not a value we can render.
  }
  return undefined;
}

function isCopyList(
  copy: VanillaOpenCookieMountOptions["copy"],
): copy is readonly VanillaOpenCookieCopy[] {
  return Array.isArray(copy);
}

/** Letters, then subtags of letters or digits, joined by "-". */
const LANGUAGE_TAG = /^[a-z]+(?:-[a-z\d]+)*$/iu;

/** A language tag the browser also accepts, as the banner's text needs. */
function languageTag(lang: string): boolean {
  if (!LANGUAGE_TAG.test(lang)) return false;
  try {
    Intl.getCanonicalLocales(lang);
    return true;
  } catch {
    return false;
  }
}

/**
 * Each copy of a list, checked and kept as it was read: every text of the
 * banner, non-blank, a `lang` that is a language tag, and one copy for each
 * language ignoring case.
 */
function captureCopies(
  copies: readonly unknown[],
): readonly VanillaOpenCookieCopy[] {
  if (copies.length === 0) {
    throw new TypeError("copy must list at least one copy.");
  }
  const languages = new Map<string, string>();
  return Array.from(copies, (entry, index) => {
    const name = `copy[${String(index)}]`;
    if (typeof entry !== "object" || entry === null) {
      throw new TypeError(
        `${name} must be an object with every text of the banner.`,
      );
    }
    const captured: Partial<Record<keyof VanillaOpenCookieCopy, string>> = {};
    for (const text of Object.keys(
      DEFAULT_COPY,
    ) as (keyof VanillaOpenCookieCopy)[]) {
      const value = ownDataField(entry, text);
      // Added after the other texts: a copy may leave it out.
      if (value === undefined && text === "keptOff") continue;
      if (typeof value !== "string" || value.trim() === "") {
        throw new TypeError(`${name}.${text} must be a non-blank string.`);
      }
      captured[text] = value;
    }
    const copy = captured as VanillaOpenCookieCopy;
    const field = `${name}.lang ${JSON.stringify(copy.lang)}`;
    if (!languageTag(copy.lang)) {
      throw new TypeError(
        `${field} is not a language tag, such as "en", "de-AT" or "zh-Hant".`,
      );
    }
    const earlier = languages.get(copy.lang.toLowerCase());
    if (earlier !== undefined) {
      throw new TypeError(
        `${field} repeats ${earlier}; give each language one copy.`,
      );
    }
    languages.set(copy.lang.toLowerCase(), field);
    return Object.freeze(copy);
  });
}

/**
 * Refuses a list of copies the banner cannot use, before anything is
 * inserted. One copy is not checked: English fills what it leaves out.
 * @internal
 */
export function assertBannerCopy(
  copy: VanillaOpenCookieMountOptions["copy"],
): void {
  if (isCopyList(copy)) captureCopies(copy);
}

/**
 * The copy the banner shows, chosen once when OpenCookie starts. One copy is
 * used as given. From a list, RFC 4647 lookup ignoring case: the copy whose
 * `lang` is the page's `<html lang>`, else that tag without its last subtag
 * (and a single-character subtag left at its end), down to the primary
 * language; else the first copy. Both the banner and the language each
 * decision records come from this choice. @internal
 */
export function chooseCopy(
  copy: VanillaOpenCookieMountOptions["copy"],
  document: Document,
): Partial<VanillaOpenCookieCopy> | undefined {
  if (!isCopyList(copy)) return copy;
  const copies = captureCopies(copy);
  let range = (document.documentElement.getAttribute("lang") ?? "")
    .trim()
    .toLowerCase();
  while (range !== "") {
    const wanted = range;
    const chosen = copies.find(({ lang }) => lang.toLowerCase() === wanted);
    if (chosen !== undefined) return chosen;
    range = range.slice(0, Math.max(range.lastIndexOf("-"), 0));
    if (range.at(-2) === "-") range = range.slice(0, -2);
  }
  return copies[0];
}

/** A banner address is a site path, a fragment, or an absolute http(s) URL. */
function acceptedLinkAddress(href: string): boolean {
  // A browser treats "\" as "/" and drops tabs and line breaks inside a scheme.
  if (href.includes("\\")) return false;
  for (const character of href) {
    const code = character.codePointAt(0);
    if (code !== undefined && (code <= 0x1f || code === 0x7f)) return false;
  }
  const address = href.trim();
  if (address.startsWith("/") && !address.startsWith("//")) return true;
  if (address.startsWith("#")) return true;
  try {
    const url = new URL(address);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Refuses a banner link that could run script, or a blank label, before
 * anything is mounted, and keeps the address and label it checked. @internal
 */
function captureBannerLink(link: unknown): VanillaOpenCookieLink {
  if (typeof link !== "object" || link === null) {
    throw new TypeError("An OpenCookie link needs a label.");
  }
  const label = ownDataField(link, "label");
  const href = ownDataField(link, "href");
  if (typeof label !== "string" || label.trim() === "") {
    throw new TypeError("An OpenCookie link needs a label.");
  }
  if (typeof href !== "string" || !acceptedLinkAddress(href)) {
    throw new TypeError(
      "An OpenCookie link address must be an http(s) URL, a site path, or a fragment.",
    );
  }
  return Object.freeze({ href, label });
}

/**
 * The banner's links, each checked and kept as it was read, so a list or a
 * link the site changes later changes nothing the banner shows. @internal
 */
export function assertBannerLinks(
  links: readonly VanillaOpenCookieLink[] | undefined,
): readonly VanillaOpenCookieLink[] | undefined {
  if (links === undefined) return undefined;
  if (!Array.isArray(links)) {
    throw new TypeError("OpenCookie links must be a list.");
  }
  return Object.freeze(Array.from(links, captureBannerLink));
}

const STYLES = `:where(.oc-root){--oc-ink:#0f172a;--oc-paper:#ffffff;--oc-muted:#475569;--oc-accent:#1d4ed8;--oc-radius:12px;--oc-border:color-mix(in srgb,var(--oc-ink) 14%,transparent);--oc-shadow:0 12px 32px color-mix(in srgb,var(--oc-ink) 18%,transparent);position:relative;z-index:2147483000;color:var(--oc-ink);font-family:inherit;line-height:1.45}.oc-root *{box-sizing:border-box}:where(.oc-root *){color:var(--oc-ink)}.oc-bar{position:fixed;inset:auto 1rem 1rem;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,36rem);gap:1rem;align-items:center;max-width:72rem;margin-inline:auto;border:1px solid var(--oc-border);border-radius:var(--oc-radius);background:var(--oc-paper);box-shadow:var(--oc-shadow);padding:1rem;max-height:calc(100vh - 2rem);max-height:calc(100dvh - 2rem);overflow:auto;container-type:inline-size}.oc-bar-copy{grid-column:1 / -1;min-width:0}.oc-bar-links{grid-column:1;grid-row:2;display:flex;flex-wrap:wrap;gap:.5rem 1rem;align-items:center;min-width:0}.oc-link{color:var(--oc-accent);font-size:.875rem;font-weight:500;text-decoration:underline}.oc-bar-title{max-width:none;margin:0;padding-right:4.5rem;font-size:1.125rem;font-weight:700;letter-spacing:normal;line-height:1.3}.oc-bar-description{max-width:none;margin:.5rem 0 0;color:var(--oc-muted);font-size:1rem}.oc-panel{width:min(100% - 2rem,40rem);max-height:calc(100vh - 2rem);margin:auto;overflow:auto;border:1px solid var(--oc-border);border-radius:var(--oc-radius);background:var(--oc-paper);color:var(--oc-ink);box-shadow:var(--oc-shadow);padding:clamp(1.25rem,3vw,2rem)}.oc-panel::backdrop{background:rgba(23,25,18,.56)}.oc-meta{margin:0 0 1rem;color:var(--oc-muted);font-size:.75rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase}.oc-title{max-width:none;margin:0;font-size:1.5rem;font-weight:700;letter-spacing:normal;line-height:1.2}.oc-description{max-width:56ch;margin:1rem 0 1.5rem;color:var(--oc-muted);font-size:1rem}.oc-alert{margin:0 0 1rem;border:1px solid var(--oc-border);padding:.875rem;font-weight:700}.oc-exceptions{margin:0 0 1.5rem;border:1px solid var(--oc-border);border-radius:var(--oc-radius);padding:1rem}.oc-exceptions h3{margin:0 0 .5rem;font-size:1rem}.oc-exceptions ul{display:grid;gap:.5rem;margin:0;padding:0;list-style:none}.oc-exceptions small{display:block;color:var(--oc-muted)}.oc-notice{position:fixed;top:1rem;right:1rem;width:min(calc(100% - 2rem),28rem);border:1px solid var(--oc-border);border-radius:var(--oc-radius);background:var(--oc-paper);box-shadow:var(--oc-shadow);padding:1rem}.oc-notice .oc-btn{width:100%}.oc-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.75rem}.oc-bar-actions{grid-column:2;grid-row:2;justify-self:end;min-width:0;width:100%;max-width:36rem;grid-template-columns:repeat(3,minmax(0,1fr))}.oc-bar-actions .oc-btn{width:100%;min-width:0}.oc-btn{min-height:2.75rem;border:1px solid var(--oc-border);border-radius:calc(var(--oc-radius) - 4px);background:transparent;color:var(--oc-ink);font:inherit;font-weight:600;overflow-wrap:anywhere;cursor:pointer;padding:.75rem 1rem}.oc-alert,.oc-btn--choice{background:var(--oc-accent);color:var(--oc-paper);border-color:var(--oc-accent)}.oc-btn--quiet,.oc-btn--withdraw{background:transparent;color:var(--oc-accent);border-color:var(--oc-accent)}.oc-actions>.oc-btn:not(.oc-btn--choice){grid-column:1 / -1}.oc-btn--dismiss{position:absolute;top:.65rem;right:.75rem;min-height:2.75rem;border:0;background:transparent;box-shadow:none;color:var(--oc-muted);font-weight:500;text-decoration:none}.oc-btn--dismiss:hover,.oc-btn--dismiss:focus-visible{text-decoration:underline}.oc-purposes{display:grid;gap:.5rem;margin:0 0 1rem;padding:0;border:0}.oc-purposes legend{display:flex;width:100%;margin:0;padding:0;font-weight:700}.oc-purpose{display:flex;flex-direction:row-reverse;justify-content:space-between;align-items:center;gap:.75rem;border:1px solid var(--oc-border);border-radius:8px;padding:.875rem;cursor:pointer}.oc-purpose.oc-category{flex:1;width:100%;border-color:transparent;font-weight:700}.oc-purpose input{appearance:none;-webkit-appearance:none;width:44px;height:24px;margin:0;flex:0 0 auto;border:1px solid var(--oc-border);border-radius:999px;background:color-mix(in srgb,var(--oc-ink) 12%,var(--oc-paper));position:relative}.oc-purpose input::before{content:"";position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:999px;background:var(--oc-paper)}.oc-purpose input:checked{background:var(--oc-accent);border-color:var(--oc-accent)}.oc-purpose input:checked::before{left:22px}.oc-purpose input:indeterminate{background:color-mix(in srgb,var(--oc-accent) 40%,var(--oc-paper));border-color:var(--oc-accent)}.oc-purpose input:indeterminate::before{left:12px}.oc-purpose input:disabled{opacity:.45}.oc-purpose small{display:block;margin-top:.15rem;color:var(--oc-muted);font-size:.875rem;font-weight:400}.oc-btn:focus-visible,.oc-link:focus-visible,.oc-purpose input:focus-visible,.oc-title:focus-visible{outline:4px solid var(--oc-ink);outline-offset:3px}.oc-launcher{position:fixed;right:1rem;bottom:1rem;border:1px solid var(--oc-border);border-radius:999px;background:var(--oc-paper);box-shadow:var(--oc-shadow)}.oc-launcher:focus-visible{outline:4px solid var(--oc-ink);outline-offset:3px;box-shadow:0 0 0 3px var(--oc-paper),var(--oc-shadow)}@container (max-width:46rem){.oc-bar-actions{grid-column:1 / -1;grid-row:2;justify-self:end}.oc-bar-links{grid-column:1 / -1;grid-row:3}}@media (max-width:36rem){.oc-bar{inset:auto .5rem .5rem;grid-template-columns:minmax(0,1fr)}.oc-bar-copy{order:1}.oc-actions{grid-template-columns:1fr}.oc-bar-actions{order:2;grid-column:1;grid-row:auto;justify-self:stretch;width:auto;max-width:none;grid-template-columns:repeat(2,minmax(0,1fr))}.oc-bar-links{order:3;grid-column:1;grid-row:auto}.oc-bar-actions .oc-btn--quiet{grid-column:1 / -1}}@supports (color:light-dark(red,red)){:where(.oc-root){--oc-ink:light-dark(#0f172a,#e8eefc);--oc-paper:light-dark(#ffffff,#0b1220);--oc-muted:light-dark(#475569,#9fb0cc);--oc-accent:light-dark(#1d4ed8,#5b8cff)}.oc-panel::backdrop{background:light-dark(rgba(23,25,18,.56),rgba(0,0,0,.72))}}@media (forced-colors:active){.oc-purpose input{appearance:auto;-webkit-appearance:auto;width:auto;height:auto}.oc-purpose input::before{content:none}}@media (prefers-reduced-motion:reduce){.oc-root *{scroll-behavior:auto!important;transition-duration:.01ms!important;animation-duration:.01ms!important;animation-iteration-count:1!important}}.oc-bar:focus{outline:none}`;

let mountSequence = 0;

function allowedResources(client: OpenCookie): readonly string[] {
  return client
    .getSnapshot()
    .runtime.effectiveAccess.resources.filter(
      (resource) => resource.access === "allowed",
    )
    .map((resource) => resource.resourceId);
}

// A hand-wired client runs its own controllers. Reload when a stored choice
// blocks a resource or revokes one of its purposes while it remains allowed.
function reloadRevokedResources(
  client: OpenCookie,
  document: Document,
  allowedBefore: () => readonly string[],
  revoked: readonly string[],
  reloadAllowed: () => boolean,
): readonly string[] {
  const allowed = allowedResources(client);
  const { resources } = client.getSnapshot().runtime.accessPolicy;
  if (
    allowedBefore().some(
      (resourceId) =>
        !allowed.includes(resourceId) ||
        resources.some(
          (resource) =>
            resource.id === resourceId &&
            resource.purposeIds.some((purposeId) =>
              revoked.includes(purposeId),
            ),
        ),
    )
  ) {
    if (reloadAllowed()) document.defaultView?.location.reload();
  }
  return allowed;
}

type MountArguments =
  Parameters<typeof mountHost> extends [unknown, ...infer Args] ? Args : never;

/** Mounts a hand-wired client, including its default revocation check. @internal */
export function mountOpenCookieHost(
  ...args: MountArguments
): MountedOpenCookie {
  return mountHost(reloadRevokedResources, ...args);
}

/** The browser runtime supplies its own resource reconciliation callback. @internal */
export function mountOpenCookieRuntimeHost(
  ...args: MountArguments
): MountedOpenCookie {
  return mountHost(undefined, ...args);
}

function mountHost(
  reloadRevoked: typeof reloadRevokedResources | undefined,
  options: VanillaOpenCookieHostOptions,
  resolveDependencies: VanillaPurposeDependencyResolver,
  resolveCategoryDependencies: VanillaCategoryDependencyResolver,
  expandCategories: VanillaCategorySelectionResolver,
  projectPresentationSections: VanillaPolicyPresentationResolver,
  // Checks this tab's own stored decision when another tab announces one; the
  // default reloads, for a host that cannot read its store.
  onDecisionElsewhere?: () => void,
  // Runs once a decision made in this tab is stored, after the other tabs are
  // told of it, with the purposes the last stored decision permitted and this
  // one does not.
  onDecisionStored?: (revokedPurposeIds: readonly string[]) => void,
  // The policy's text in the copy's language; without it, its own text.
  resolveText?: VanillaPolicyTextResolver,
  // The page's own entry point, where it replaces the launcher.
  ownEntryPoint?: VanillaOwnEntryPoint,
  // The client's reconcile effects, when the entry point created the client.
  // Without them, as for a client the site creates, no purpose is kept
  // announced while a new choice is stored.
  reconcileFeed?: VanillaReconcileFeed,
  // The copy chosen for the page's language and the resolved document, so the
  // caller's own options object goes to the host unchanged.
  shown?: {
    readonly copy: Partial<VanillaOpenCookieCopy> | undefined;
    readonly document: Document;
  },
  // Hands the entry point the gate to ask right before it reloads the page
  // for a decision, so a reload during a narrowed start cannot loop.
  registerReloadGate?: (gate: () => boolean) => void,
): MountedOpenCookie {
  // Read once: the bar shows these links, as they were checked here.
  const bannerLinks = assertBannerLinks(options.links);
  const purposeStores =
    options.purposeStores === undefined
      ? undefined
      : parsePurposeStores(
          options.purposeStores,
          options.client
            .getSnapshot()
            .policySnapshot.policy.purposes.map(({ id }) => id),
        );
  const resolvedDocument =
    shown === undefined
      ? resolveDocument(options.document, MOUNT_DOCUMENT_REQUIRED)
      : shown.document;
  const element = <Tag extends keyof HTMLElementTagNameMap>(
    tagName: Tag,
    properties?: Partial<HTMLElementTagNameMap[Tag]>,
  ): HTMLElementTagNameMap[Tag] =>
    Object.assign(resolvedDocument.createElement(tagName), properties);
  const button = (
    label: string,
    action: string,
    className: string,
    onClick: () => void,
  ): HTMLButtonElement => {
    const control = element("button", {
      className: `oc-btn ${className}`,
      textContent: label,
      type: "button",
    });
    control.dataset["ocAction"] = action;
    control.addEventListener("click", onClick);
    return control;
  };
  const { client, nonce } = options;
  const host = resolvedDocument.body;
  const instanceId = `oc-${String(++mountSequence)}`;
  const barTitleId = `${instanceId}-bar-title`;
  const barDescriptionId = `${instanceId}-bar-description`;
  const titleId = `${instanceId}-title`;
  const descriptionId = `${instanceId}-description`;
  const exceptionsTitleId = `${instanceId}-exceptions-title`;
  const copy = resolveCopy(shown === undefined ? options.copy : shown.copy);
  let selectedPurposes = new Set<string>();
  const root = element("div", { className: "oc-root", lang: copy.lang });
  root.dataset["ocRoot"] = instanceId;
  const style = element("style", { textContent: STYLES });
  style.dataset["opencookie"] = instanceId;
  if (nonce !== undefined) style.setAttribute("nonce", nonce);
  // First in <head>, so a site rule of equal specificity wins by order.
  resolvedDocument.head.prepend(style);
  const surface = element("div");
  const dialog = element("dialog", { className: "oc-panel" });
  dialog.setAttribute("aria-labelledby", titleId);
  dialog.setAttribute("aria-describedby", descriptionId);
  root.append(surface, dialog);
  host.append(root);

  // WCAG 2.4.11: while the fixed bar shows, the page scrolls focus clear of
  // it and has room at its end to do so. The page's own padding returns after.
  const page = resolvedDocument.documentElement;
  let reserve: HTMLElement | undefined;
  let reserveObserver: ResizeObserver | undefined;
  let pagePadding = "";
  const releaseBarSpace = (): void => {
    reserveObserver?.disconnect();
    reserveObserver = undefined;
    if (reserve === undefined) return;
    reserve.remove();
    reserve = undefined;
    page.style.scrollPaddingBottom = pagePadding;
  };
  const reserveBarSpace = (bar: HTMLElement): void => {
    const fit = (): void => {
      const space = `${String(Math.ceil(bar.getBoundingClientRect().height) + 32)}px`;
      if (reserve === undefined) return;
      reserve.style.height = space;
      page.style.scrollPaddingBottom = space;
    };
    releaseBarSpace();
    pagePadding = page.style.scrollPaddingBottom;
    reserve = element("div");
    reserve.dataset["ocReserve"] = "";
    reserve.setAttribute("aria-hidden", "true");
    host.append(reserve);
    fit();
    const Observer = resolvedDocument.defaultView?.ResizeObserver;
    if (Observer !== undefined) {
      reserveObserver = new Observer(fit);
      reserveObserver.observe(bar);
    }
  };

  let destroyed = false;
  let settingsVisible = false;
  let draftDirty = false;
  let settingsOpener: HTMLElement | undefined;
  let renderedPrompt: boolean | undefined;
  // Closing the bar hides it for this page view and records nothing.
  let barDismissed = false;
  let preferencesWereOpen = false;
  let promptActive = false;
  let synchronizedAccessConsent:
    OpenCookieSnapshot["runtime"]["accessConsent"] | undefined;
  let synchronizedPendingGrant: OpenCookieSnapshot["pendingGrant"] | undefined;
  const previouslyFocused = resolvedDocument.activeElement;

  // Without the launcher, the page's own entry point takes its place.
  const entryPoint = (): HTMLElement | null | undefined =>
    surface.querySelector<HTMLElement>('[data-oc-action="open"]') ??
    (renderedPrompt === false ? ownEntryPoint?.(resolvedDocument) : null);
  const focusLauncher = (): void => {
    if (destroyed || dialog.open) return;
    entryPoint()?.focus({ preventScroll: true });
  };
  // Once, after the first paint: a first visit with nowhere else to keep
  // focus meets the choice. A stored record, an open dialog, or a page that
  // already focused something is left alone.
  let consideredFirstVisitFocus = false;
  const focusFirstVisitBar = (): void => {
    if (consideredFirstVisitFocus) return;
    consideredFirstVisitFocus = true;
    if (destroyed || renderedPrompt !== true || dialog.open) return;
    if (client.getSnapshot().record !== undefined) return;
    const active = resolvedDocument.activeElement;
    if (
      active !== null &&
      active !== resolvedDocument.body &&
      active !== resolvedDocument.documentElement
    ) {
      return;
    }
    surface
      .querySelector<HTMLElement>(".oc-bar")
      ?.focus({ preventScroll: true });
  };
  const decisionFailed = (error: unknown): void => {
    focusLauncher();
    options.onError?.(error);
  };

  // True once the narrowed start is judged, or a choice made through this mount
  // stored a decision before: that decision is the visitor's own, not a start.
  let narrowedStartJudged = false;
  // Choices made through this mount that have not settled; the judgment waits
  // for them. One that stored a decision cancels it. One that stored nothing
  // leaves it to run as if it had not been made. Trying again to save the
  // grant the first read loaded is no choice of the visitor's.
  let choicesRunning = 0;
  // The purposes the last save kept off because the page's start could not
  // read the stored choice; the alert names them until the next choice.
  let keptOff: readonly string[] = [];
  const runDecision = (
    operation: () => Promise<unknown>,
    retryOfLoaded = false,
  ): void => {
    keptOff = [];
    let pending: Promise<unknown>;
    const counted = !(retryOfLoaded && loadedGrantPending());
    if (counted) choicesRunning += 1;
    const settled = (result: unknown): void => {
      if (!counted) return;
      choicesRunning -= 1;
      const outcome =
        typeof result === "object" && result !== null && "outcome" in result
          ? result.outcome
          : undefined;
      if (
        outcome === "committed" ||
        outcome === "degraded" ||
        outcome === "pending"
      ) {
        narrowedStartJudged = true;
      }
      judgeNarrowedStart();
    };
    try {
      pending = operation();
    } catch (error: unknown) {
      settled(undefined);
      decisionFailed(error);
      return;
    }
    focusLauncher();
    void pending.then(
      (result) => {
        settled(result);
        focusLauncher();
      },
      (error: unknown) => {
        settled(undefined);
        decisionFailed(error);
      },
    );
  };

  const openSettingsFrom = (opener: HTMLElement): void => {
    settingsOpener = opener;
    settingsVisible = true;
    if (!client.getSnapshot().preferencesOpen) client.openPreferences();
    render();
  };

  const restoreOpenerFocus = (): void => {
    if (!destroyed && settingsOpener?.isConnected) settingsOpener.focus();
  };

  const permittedNow = (): readonly string[] =>
    client.getSnapshot().runtime.permittedPurposeIds;
  const withoutPermitted = (purposeIds: readonly string[]): readonly string[] =>
    [...new Set(purposeIds)].filter(
      (purposeId) => !permittedNow().includes(purposeId),
    );
  // After a failed start, until a read succeeds, the page does not prompt.
  const promptHeldBack = (): boolean =>
    awaitingRead && client.getSnapshot().readiness === "uninitialized";
  const closeDialog = (notifyClient: boolean): void => {
    settingsVisible = false;
    draftDirty = false;
    // Core refuses to close its choices while it prompts and publishes
    // nothing, so the page renders itself, which closes the dialog.
    if (notifyClient) client.closePreferences();
    render();
  };

  const barLinkRow = (): HTMLElement | undefined => {
    if (!bannerLinks?.length) return undefined;
    const nav = element("nav", { className: "oc-bar-links" });
    for (const link of bannerLinks) {
      const anchor = element("a", { className: "oc-link" });
      anchor.setAttribute("href", link.href.trim());
      anchor.textContent = link.label;
      nav.append(anchor);
    }
    return nav;
  };

  // While a confirmed choice the page loaded is announced, it draws nothing for
  // up to half a second, so the bar does not flash for a visitor who has answered.
  // The wait ends by itself: whatever comes of the announcement, the page then
  // draws what the snapshot says. A visitor who opens the settings ends it.
  // The first draw after it began ends it for good.
  let restoreWait: ReturnType<typeof setTimeout> | undefined;
  let restoreWaited = false;
  const render = (): void => {
    if (destroyed) return;
    const snapshot = client.getSnapshot();
    if (
      renderedPrompt === undefined &&
      !restoreWaited &&
      !settingsVisible &&
      snapshot.record !== undefined &&
      snapshot.pendingGrant?.phase === "broadcast"
    ) {
      restoreWait ??= setTimeout(() => {
        if (restoreWaited) return;
        restoreWaited = true;
        render();
      }, 500);
      return;
    }
    restoreWaited ||= restoreWait !== undefined;
    const runtime = snapshot.runtime;
    const accessConsent = runtime.accessConsent;
    const pendingGrant = snapshot.pendingGrant;
    // Core opens the choices with its own prompt, which is on before any
    // read. While the prompt is held back, only the visitor opens them.
    const preferencesOpen = promptHeldBack()
      ? settingsVisible
      : snapshot.preferencesOpen;
    const policy = snapshot.policySnapshot.policy;
    const text = resolveText?.(policy, copy.lang) ?? policy;
    // The text is in policy order: each purpose shows its text in the page's
    // language, and keeps its dependencies.
    const purposeById = new Map(
      policy.purposes.map((purpose, index) => [
        purpose.id,
        { ...purpose, ...text.purposes[index] },
      ]),
    );
    const requirements = (purposeId: string): readonly string[] =>
      resolveDependencies(policy, purposeId);
    // A restricted grant stays recorded but is never shown as granted.
    const restricted = new Set(runtime.restrictedPurposeIds);
    const shown = (purposeIds: ReadonlySet<string>): Set<string> =>
      new Set(
        [...purposeIds].filter((purposeId) => !restricted.has(purposeId)),
      );
    const supported = (purposeIds: Iterable<string>): Set<string> => {
      const selection = new Set(
        [...purposeIds].filter((purposeId) => purposeById.has(purposeId)),
      );
      return new Set(
        [...selection].filter((purposeId) =>
          requirements(purposeId).every((requiredId) =>
            selection.has(requiredId),
          ),
        ),
      );
    };
    const persistenceFailed =
      snapshot.lastPersistenceStatus?.startsWith("failed") === true;
    const persistenceFailure =
      pendingGrant?.phase === "persistence" || persistenceFailed;
    const failedMethod = persistenceFailed
      ? snapshot.record?.method
      : undefined;
    const preferencesJustOpened = preferencesOpen && !preferencesWereOpen;
    if (preferencesJustOpened) {
      draftDirty = false;
    }
    // A region profile's opt-out default is the one first visit core does
    // not prompt for. Nothing is stored, so the choices start from what it
    // permits, and the settings offer Reject all while it applies.
    const optOutDefault =
      runtime.consentEvaluation.status === "first-visit" &&
      !runtime.consentEvaluation.prompt;
    if (pendingGrant === undefined) synchronizedPendingGrant = undefined;
    if (
      pendingGrant !== undefined &&
      (pendingGrant.transitionId !== synchronizedPendingGrant?.transitionId ||
        pendingGrant.phase !== synchronizedPendingGrant.phase ||
        pendingGrant.grantedPurposeIds.length !==
          synchronizedPendingGrant.grantedPurposeIds.length ||
        pendingGrant.grantedPurposeIds.some(
          (purposeId, index) =>
            purposeId !== synchronizedPendingGrant?.grantedPurposeIds[index],
        ))
    ) {
      selectedPurposes = supported(pendingGrant.grantedPurposeIds);
      synchronizedPendingGrant = pendingGrant;
      draftDirty = false;
    } else if (
      pendingGrant === undefined &&
      !persistenceFailure &&
      (preferencesJustOpened ||
        !settingsVisible ||
        (!draftDirty && accessConsent !== synchronizedAccessConsent))
    ) {
      selectedPurposes = supported(
        optOutDefault
          ? runtime.permittedPurposeIds
          : accessConsent.decisions.flatMap((decision) =>
              decision.decision === "granted" ? [decision.purposeId] : [],
            ),
      );
      synchronizedAccessConsent = accessConsent;
    }
    // A page that could not read its stored choice does not prompt: before any
    // read the snapshot is a first visit, and the visitor may have chosen.
    const prompt =
      !promptHeldBack() &&
      (runtime.policyReconciliation?.prompt ??
        runtime.consentEvaluation.prompt);
    promptActive = prompt;
    if (!prompt) barDismissed = false;
    const showBar = prompt && !barDismissed;
    const appendPersistenceFailure = (
      messageParent: HTMLElement,
      actionParent?: HTMLElement,
    ): void => {
      const alert = element("p", {
        className: "oc-alert",
        textContent: copy.persistenceFailure,
      });
      alert.setAttribute("role", "alert");
      messageParent.append(alert);
      if (pendingGrant?.phase === "persistence") {
        actionParent?.append(
          button(
            copy.retryPersistence,
            "retry-pending-grant",
            "oc-btn--save",
            () => {
              runDecision(client.retryPendingGrant, true);
            },
          ),
        );
      } else if (failedMethod === "withdrawal") {
        actionParent?.append(
          button(
            copy.retryPersistence,
            "retry-withdrawal",
            "oc-btn--save",
            () => {
              runDecision(client.withdrawConsent);
            },
          ),
        );
      } else if (failedMethod === "reject-all") {
        actionParent?.append(
          button(copy.rejectAll, "reject-all", "oc-btn--choice", () => {
            runDecision(client.rejectAll);
          }),
        );
      } else if (failedMethod === "granular") {
        // Resubmits exactly the choices that failed to save.
        const granted = (snapshot.record?.decisions ?? []).flatMap(
          (decision) =>
            decision.value === "granted" ? [decision.purposeId] : [],
        );
        actionParent?.append(
          button(copy.retryPersistence, "retry-save", "oc-btn--save", () => {
            runDecision(() => client.savePreferences(granted));
          }),
        );
      }
    };
    if (
      persistenceFailure &&
      !prompt &&
      !settingsVisible &&
      renderedPrompt !== undefined &&
      preferencesOpen
    ) {
      client.closePreferences();
      return;
    }
    if (!prompt && preferencesOpen && preferencesJustOpened) {
      settingsVisible = true;
    } else if (!prompt && !preferencesOpen) {
      settingsVisible = false;
    }

    if (
      renderedPrompt !== showBar &&
      (!settingsVisible || settingsOpener?.isConnected !== true)
    ) {
      surface.replaceChildren();
      if (showBar) {
        const bar = element("section", { className: "oc-bar" });
        bar.setAttribute("aria-labelledby", barTitleId);
        bar.setAttribute("aria-describedby", barDescriptionId);
        bar.setAttribute("tabindex", "-1");
        const barCopy = element("div", { className: "oc-bar-copy" });
        const barTitle = element("h2", {
          className: "oc-bar-title",
          id: barTitleId,
          textContent: copy.title,
        });
        const barDescription = element("p", {
          className: "oc-bar-description",
          id: barDescriptionId,
          textContent: copy.description,
        });
        const barActions = element("div", {
          className: "oc-actions oc-bar-actions",
        });
        const reject = button(
          copy.rejectAll,
          "reject-all",
          "oc-btn--choice",
          () => {
            runDecision(client.rejectAll);
          },
        );
        const accept = button(
          copy.acceptAll,
          "accept-all",
          "oc-btn--choice",
          () => {
            runDecision(client.acceptAll);
          },
        );
        const settings = button(
          copy.manage,
          "settings",
          "oc-btn--choice oc-btn--quiet",
          () => {
            openSettingsFrom(settings);
          },
        );
        const dismissBar = (): void => {
          barDismissed = true;
          render();
          focusLauncher();
        };
        const dismiss = button(
          copy.dismiss,
          "dismiss",
          "oc-btn--dismiss",
          dismissBar,
        );
        bar.addEventListener("keydown", (event) => {
          if (event.key === "Escape") dismissBar();
        });
        barActions.append(reject, accept, settings);
        barCopy.append(barTitle, barDescription);
        const links = barLinkRow();
        bar.append(dismiss, barCopy, barActions);
        if (links !== undefined) bar.append(links);
        surface.append(bar);
        reserveBarSpace(bar);
      } else {
        releaseBarSpace();
        if (!ownEntryPoint?.(resolvedDocument)) {
          const launcher = button(copy.open, "open", "oc-launcher", () => {
            openSettingsFrom(launcher);
          });
          surface.append(launcher);
        }
      }
      renderedPrompt = showBar;
    }
    surface.querySelector(".oc-notice")?.remove();
    // A purpose a later choice turned on is no longer off.
    keptOff = withoutPermitted(keptOff);
    if (persistenceFailure || keptOff.length > 0) {
      const notice = element("div", { className: "oc-notice" });
      if (persistenceFailure) {
        appendPersistenceFailure(notice, settingsVisible ? undefined : notice);
      } else {
        // The settings turn on what the save kept off; Close leaves it off.
        const alert = element("p", {
          className: "oc-alert",
          textContent: `${copy.keptOff ?? DEFAULT_COPY.keptOff} ${keptOff
            .map((purposeId) => purposeById.get(purposeId)?.label ?? purposeId)
            .join(", ")}.`,
        });
        alert.setAttribute("role", "alert");
        const actions = element("div", { className: "oc-actions" });
        const settings = button(
          copy.manage,
          "settings",
          "oc-btn--choice",
          () => {
            keptOff = [];
            openSettingsFrom(entryPoint() ?? settings);
          },
        );
        actions.append(
          settings,
          button(
            copy.dismiss,
            "dismiss",
            "oc-btn--choice oc-btn--quiet",
            () => {
              keptOff = [];
              render();
              focusLauncher();
            },
          ),
        );
        notice.append(alert, actions);
      }
      surface.append(notice);
    }

    preferencesWereOpen = preferencesOpen;
    if (!settingsVisible) {
      if (dialog.open) {
        dialog.close();
        restoreOpenerFocus();
      }
      dialog.replaceChildren();
      return;
    }

    const activeDialogElement = dialog.contains(resolvedDocument.activeElement)
      ? (resolvedDocument.activeElement as HTMLElement)
      : undefined;
    const focusedAction = activeDialogElement?.dataset["ocAction"];
    const focusedInput =
      activeDialogElement?.tagName === "INPUT"
        ? (activeDialogElement as HTMLInputElement)
        : undefined;
    const titleHadFocus = activeDialogElement?.classList.contains("oc-title");
    dialog.replaceChildren();

    const eyebrow = element("p", {
      className: "oc-meta",
      textContent: copy.eyebrow,
    });
    const title = element("h2", {
      className: "oc-title",
      id: titleId,
      tabIndex: -1,
      textContent: copy.title,
    });
    const description = element("p", {
      className: "oc-description",
      id: descriptionId,
      textContent: copy.description,
    });
    const actions = element("div", { className: "oc-actions" });

    dialog.append(eyebrow, title, description);
    const declaredExceptions = runtime.accessPolicy.resources.filter(
      (resource) => resource.access === "declared-exception",
    );
    if (declaredExceptions.length > 0) {
      const exceptions = element("section", { className: "oc-exceptions" });
      exceptions.dataset["ocExceptions"] = "";
      exceptions.setAttribute("aria-labelledby", exceptionsTitleId);
      const exceptionsTitle = element("h3", {
        id: exceptionsTitleId,
        textContent: copy.notControlled,
      });
      const exceptionList = element("ul");
      for (const resource of declaredExceptions) {
        const item = element("li");
        const resourceId = element("strong", {
          textContent: resource.label ?? resource.id,
        });
        const reason = element("small", {
          textContent: resource.exceptionReason,
        });
        item.append(resourceId, reason);
        exceptionList.append(item);
      }
      exceptions.append(exceptionsTitle, exceptionList);
      dialog.append(exceptions);
    }
    if (persistenceFailure) {
      appendPersistenceFailure(dialog, actions);
    }

    const purposes = element("div");
    const categoryInputs: HTMLInputElement[] = [];
    const purposeInputs: HTMLInputElement[] = [];
    const presentation = projectPresentationSections(
      policy,
      shown(selectedPurposes),
    );
    const shownCategoryLabel = (categoryId: string): string =>
      text.categories.find(({ id }) => id === categoryId)?.label ?? categoryId;
    // One purpose whose label is the category's is the section. The category
    // checkbox and legend would only repeat that name.
    const purposeStandsForCategory = (
      section: VanillaPolicyPresentationSection,
    ): boolean => {
      if (section.categoryId === null || section.purposeIds.length !== 1) {
        return false;
      }
      const purpose = purposeById.get(section.purposeIds[0] ?? "");
      if (purpose === undefined) return false;
      return (
        purpose.label.trim().toLocaleLowerCase(copy.lang) ===
        shownCategoryLabel(section.categoryId)
          .trim()
          .toLocaleLowerCase(copy.lang)
      );
    };
    const synchronizeChoices = (): void => {
      for (const input of purposeInputs) {
        input.checked =
          selectedPurposes.has(input.value) && !restricted.has(input.value);
      }
      let categoryIndex = 0;
      // Fresh projection: checked and indeterminate follow the selection.
      // A collapsed section has no category input, so it is skipped in the
      // same order the rows were built.
      for (const section of projectPresentationSections(
        policy,
        shown(selectedPurposes),
      )) {
        if (section.categoryId === null || purposeStandsForCategory(section)) {
          continue;
        }
        const input = categoryInputs[categoryIndex++] as HTMLInputElement;
        input.checked = section.checked;
        input.indeterminate = section.indeterminate;
      }
    };
    let purposeIndex = 0;
    for (const section of presentation) {
      const purposeGroup = element("fieldset", { className: "oc-purposes" });
      if (!purposeStandsForCategory(section)) {
        const purposeLegend = element("legend");
        if (section.categoryId === null) {
          purposeLegend.textContent = copy.eyebrow;
        } else {
          const categoryId = section.categoryId;
          const categoryLabel = element("label", {
            className: "oc-purpose oc-category",
          });
          const categoryInput = element("input", {
            checked: section.checked,
            indeterminate: section.indeterminate,
            name: "opencookie-category",
            type: "checkbox",
            value: categoryId,
          });
          categoryInputs.push(categoryInput);
          categoryInput.addEventListener("change", () => {
            draftDirty = true;
            const purposeIds = expandCategories(policy, [categoryId]);
            for (const purposeId of purposeIds) {
              if (restricted.has(purposeId)) continue;
              selectedPurposes[categoryInput.checked ? "add" : "delete"](
                purposeId,
              );
            }
            selectedPurposes = new Set(
              resolveCategoryDependencies(
                policy,
                [...selectedPurposes],
                categoryInput.checked ? "complete" : "supported",
              ),
            );
            synchronizeChoices();
          });
          categoryLabel.append(categoryInput, shownCategoryLabel(categoryId));
          purposeLegend.append(categoryLabel);
        }
        purposeGroup.append(purposeLegend);
      }
      for (const purposeId of section.purposeIds) {
        const purpose = purposeById.get(purposeId);
        if (purpose === undefined) continue;
        const purposeLabel = element("label", { className: "oc-purpose" });
        const input = element("input", {
          checked:
            selectedPurposes.has(purposeId) && !restricted.has(purposeId),
          disabled: restricted.has(purposeId),
          name: "opencookie-purpose",
          type: "checkbox",
          value: purposeId,
        });
        purposeInputs.push(input);
        input.addEventListener("change", () => {
          draftDirty = true;
          if (input.checked) {
            for (const requiredId of requirements(purposeId)) {
              selectedPurposes.add(requiredId);
            }
          } else {
            selectedPurposes.delete(purposeId);
            selectedPurposes = supported(selectedPurposes);
          }
          synchronizeChoices();
        });
        const purposeCopy = element("span");
        const purposeTitle = element("strong", {
          textContent: purpose.label,
        });
        purposeCopy.append(purposeTitle);
        const purposeDescription = element("small");
        // The name is the label alone; the disclosure is read as the
        // description, so it is not heard twice.
        const purposeKey = `${instanceId}-purpose-${String(purposeIndex++)}`;
        purposeTitle.id = `${purposeKey}-name`;
        purposeDescription.id = purposeKey;
        input.setAttribute("aria-labelledby", purposeTitle.id);
        input.setAttribute("aria-describedby", purposeDescription.id);
        const dependencyLabels = purpose.dependsOn.map(
          (dependencyId) =>
            purposeById.get(dependencyId)?.label ?? dependencyId,
        );
        purposeDescription.textContent = `${purpose.disclosure}${
          dependencyLabels.length
            ? ` ${copy.requires} ${dependencyLabels.join(", ")}.`
            : ""
        }${restricted.has(purposeId) ? ` ${copy.restricted}` : ""}`;
        purposeCopy.append(purposeDescription);
        purposeLabel.append(input, purposeCopy);
        purposeGroup.append(purposeLabel);
      }
      purposes.append(purposeGroup);
    }
    dialog.append(purposes, actions);
    actions.append(
      button(copy.save, "save", "oc-btn--save", () => {
        // Read before the dialog closes: a closed one starts from what is stored.
        const chosen = [...selectedPurposes].sort();
        closeDialog(false);
        // Under the opt-out default, switches that equal what it permits are
        // no choice: nothing is stored and the default stays. While another
        // choice is being saved they are one, and the last choice counts.
        if (optOutDefault && !choicesRunning && !choiceApplying()) {
          const permitted = supported(permittedNow());
          if (
            permitted.size === chosen.length &&
            chosen.every((purposeId) => permitted.has(purposeId))
          ) {
            // Close, in the same state: tell the client the settings are shut.
            if (client.getSnapshot().preferencesOpen) client.closePreferences();
            return;
          }
        }
        runDecision(() =>
          client.savePreferences(chosen).then((result) => {
            // On a page whose start could not read the stored choice, a save
            // keeps off what that choice does not grant, and leaves a stored
            // choice that grants nothing unchanged. The alert names what the
            // save kept off; the next save's result replaces it.
            const record =
              result.outcome === "unchanged"
                ? result.record
                : result.outcome === "committed" ||
                    result.outcome === "degraded"
                  ? result.effect.record
                  : undefined;
            if (record !== undefined) {
              keptOff = chosen.filter(
                (purposeId) =>
                  !record.decisions.some(
                    (decision) =>
                      decision.purposeId === purposeId &&
                      decision.value === "granted",
                  ),
              );
              render();
            }
            return result;
          }),
        );
      }),
    );

    // The bar never opens under the default, so here the visitor objects.
    if (optOutDefault) {
      actions.append(
        button(copy.rejectAll, "reject-all", "oc-btn--choice", () => {
          runDecision(client.rejectAll);
        }),
      );
    }

    if (
      snapshot.record !== undefined &&
      snapshot.record.method !== "withdrawal" &&
      accessConsent.decisions.some(
        (decision) => decision.decision === "granted",
      )
    ) {
      actions.append(
        button(copy.withdrawConsent, "withdraw", "oc-btn--withdraw", () => {
          runDecision(client.withdrawConsent);
        }),
      );
    }

    actions.append(
      button(copy.close, "close", "oc-btn--close", () => {
        closeDialog(!prompt);
      }),
    );

    if (!dialog.open) {
      dialog.showModal();
      title.focus();
    } else if (activeDialogElement !== undefined) {
      let focusTarget: HTMLElement | undefined;
      if (titleHadFocus) {
        focusTarget = title;
      } else if (focusedInput !== undefined) {
        focusTarget = [
          ...dialog.querySelectorAll<HTMLInputElement>("input"),
        ].find(
          ({ name, value }) =>
            name === focusedInput.name && value === focusedInput.value,
        );
      } else if (focusedAction !== undefined) {
        focusTarget = [
          ...dialog.querySelectorAll<HTMLElement>("[data-oc-action]"),
        ].find(({ dataset }) => dataset["ocAction"] === focusedAction);
      }
      (focusTarget ?? title).focus();
    }
  };

  const handleDialogCancel = (event: Event): void => {
    event.preventDefault();
    closeDialog(!promptActive);
  };
  const handleDialogTab = (event: KeyboardEvent): void => {
    if (event.key !== "Tab") return;
    const focusables = [
      ...dialog.querySelectorAll<HTMLElement>("button,input"),
    ];
    const backwards = event.shiftKey;
    if (
      resolvedDocument.activeElement === focusables.at(backwards ? 0 : -1) ||
      (backwards &&
        resolvedDocument.activeElement === dialog.querySelector(".oc-title"))
    ) {
      event.preventDefault();
      focusables.at(backwards ? -1 : 0)?.focus();
    }
  };
  dialog.addEventListener("cancel", handleDialogCancel);
  dialog.addEventListener("keydown", handleDialogTab);

  // The site's tabs announce each decision to each other once it is stored. A
  // tab holding a different one checks its own stored decision and reloads if
  // it changed, which stops what a withdrawal elsewhere ended; another install
  // on the origin keeps another store, so its decisions change nothing here. A
  // withdrawal takes effect here before it is stored, so announcing it then
  // would reload the others onto the decision it replaces. A tab that only
  // restores its stored decision announces nothing.
  // Two tabs that choose at once both store the same revision, so a decision is
  // told apart by what it answers too.
  const decisionIdentity = (): string => {
    const { record } = client.getSnapshot();
    return record === undefined
      ? ""
      : `${record.recordId}:${String(record.revision)}:${record.decisions.map(({ value }) => value).join()}`;
  };
  const Channel = resolvedDocument.defaultView?.BroadcastChannel;
  const decisionChannel =
    Channel === undefined ? undefined : new Channel("opencookie-decision");
  let announcedDecision = decisionIdentity();
  // Identities another tab already announced. Adopting one is not announced
  // again; a decision this tab makes has a different identity and is.
  const heardDecisions = new Set<string>();
  // True once the start has settled, whether or not it read the stored
  // decision.
  let restored = false;
  // True after a start that failed to read the stored decision, until a later
  // read shows in the snapshot. Core reads again on its next refresh,
  // adoption or choice. `settlingRead` then holds until the grant that read
  // restored, if any, is no longer pending, when the baselines for the next
  // decision are taken.
  let awaitingRead = false;
  let settlingRead = false;
  // True once the first read has succeeded, at the start or late.
  let firstReadDone = false;
  // The transitions of the grants that were pending when the page loaded: a
  // decision it restores, or a stored choice it resumes. Only `initialize()`
  // leaves a grant pending before it resolves: a choice waits for it. An
  // adoption of a widening leaves one pending after it resolves, so a grant
  // seen pending until the start settles, or still pending when it resolves,
  // is one of these.
  const loadedTransitions = new Set<string>();
  const loadedGrantPending = (): boolean =>
    loadedTransitions.has(
      client.getSnapshot().pendingGrant?.transitionId ?? "",
    );
  const noteLoadedGrant = (): void => {
    const { pendingGrant } = client.getSnapshot();
    if (pendingGrant !== undefined) {
      loadedTransitions.add(pendingGrant.transitionId);
    }
  };
  // Each purpose the pending grant grants whose required purposes it grants
  // too. A purpose whose requirement the grant drops is recorded as granted,
  // but the grant stops it once stored.
  const grantedWithRequirements = ({
    pendingGrant,
    policySnapshot,
  }: OpenCookieSnapshot): readonly string[] => {
    if (pendingGrant === undefined) return [];
    const granted = new Set(pendingGrant.grantedPurposeIds);
    return pendingGrant.grantedPurposeIds.filter((purposeId) =>
      resolveDependencies(policySnapshot.policy, purposeId).every(
        (requiredId) => granted.has(requiredId),
      ),
    );
  };
  // While a grant is pending, this tab permits nothing for a moment, yet the
  // stored decision may still grant what the grant holds, and storage once
  // deleted does not come back. The storage cleanup keeps each purpose the
  // grant grants together with every purpose that one requires, unless a
  // privacy signal restricts the purpose or one it requires, in two cases:
  // - The grant was pending when the page loaded. A write or signal that
  //   fails while this tab confirms it leaves its decision stored, and the
  //   next load applies it again. A retry whose write fails can clear that
  //   decision; the storage then stays until the next load, which finds
  //   nothing stored.
  // - The grant is in its broadcast phase, the only one in which its write
  //   was read back and matched. A correction, when confirming or signalling
  //   the choice failed, leaves the choice stored, so it ends nothing here.
  // A choice made on this page keeps nothing more in its persistence phase:
  // the runtime's list is already what both decisions keep, and it is empty
  // after a write the browser lost, which can delete the stored decision.
  // After another tab's write won, the runtime's list is what this tab's last
  // decision, the stored decision and the choice all grant, narrowed by any
  // choice another tab is still saving. It is empty when this tab cannot read
  // what is stored, or finds nothing stored. One case differs. After a grant
  // the page loaded with fails to activate, the runtime's list holds nothing
  // of that decision, which may still be stored. A choice made next that
  // fails to save keeps, of what the cleanup last kept (`lastKept`), each
  // purpose it grants too: it deletes at once only what it leaves out, as a
  // narrowing does on any page, and keeps what it still grants until the next
  // load applies whatever is stored. A choice stored and read back ends this.
  // None of this needs a reconcile feed, so a site's own client keeps the
  // same storage.
  // What the cleanup last kept while a grant was in its persistence phase.
  let lastKept: readonly string[] = [];
  const keptByStoredGrant = (): readonly string[] => {
    const snapshot = client.getSnapshot();
    const { pendingGrant, policySnapshot, runtime } = snapshot;
    if (pendingGrant === undefined) return [];
    const restricted = new Set(runtime.restrictedPurposeIds);
    const kept = grantedWithRequirements(snapshot).filter(
      (purposeId) =>
        !restricted.has(purposeId) &&
        resolveDependencies(policySnapshot.policy, purposeId).every(
          (requiredId) => !restricted.has(requiredId),
        ),
    );
    if (pendingGrant.phase !== "broadcast" && !loadedGrantPending()) {
      return kept.filter((purposeId) => lastKept.includes(purposeId));
    }
    return kept;
  };
  // Records that list, and clears it once a choice is stored and read back.
  const rememberKept = (kept: readonly string[]): void => {
    lastKept =
      client.getSnapshot().pendingGrant?.phase === "broadcast" ? [] : kept;
  };
  // What a declared purpose wrote is deleted whenever the runtime does not
  // permit it and the pending grant does not keep it. A failure is reported
  // and never stops what follows.
  const deleteUnpermittedStores = (): void => {
    const { runtime } = client.getSnapshot();
    const kept = keptByStoredGrant();
    rememberKept(kept);
    for (const [purposeId, stores] of purposeStores ?? []) {
      if (
        runtime.permittedPurposeIds.includes(purposeId) ||
        kept.includes(purposeId)
      ) {
        continue;
      }
      try {
        deleteStores(
          resolvedDocument,
          stores,
          purposeId,
          options.keepStorageName,
        );
      } catch (error: unknown) {
        try {
          if (options.onError === undefined) {
            console.error(
              "OpenCookie could not delete a purpose's declared storage.",
              error,
            );
          } else {
            options.onError(error);
          }
        } catch {
          // A failing error sink cannot stop what follows.
        }
      }
    }
  };
  // Deletes storage the last cleanup kept once nothing keeps or permits it.
  const reviewKept = (): void => {
    if (destroyed) return;
    const kept = keptByStoredGrant();
    if (
      withoutPermitted(lastKept).some((purposeId) => !kept.includes(purposeId))
    ) {
      deleteUnpermittedStores();
      return;
    }
    rememberKept(kept);
  };
  // What the visitor permits is announced as soon as this tab enforces it: a
  // narrowing before it is stored, a grant once it is. While a changed choice
  // is stored, this tab permits nothing for a moment. A purpose stays in the
  // announced list meanwhile, so that `revoked` names only what the choice
  // drops, as long as all four hold:
  // (a) the pending grant is in its broadcast phase, the only one in which
  //     the choice's write has been read back and matched;
  // (b) the purpose is in the last announced list;
  // (c) the choice grants it and every purpose it requires, so the choice
  //     permits it once stored;
  // (d) the client has not corrected that grant.
  // A correction is a reconcile effect for the pending grant's own
  // transition: storing or signalling the choice failed, so this tab permits
  // nothing until a choice is stored. It ends the keep at once, though the
  // purpose's storage stays while the stored choice grants it. Only an entry
  // point that created the client hears its reconcile effects; with a client
  // the site creates, nothing is kept. In the persistence phase, after a
  // failed write, the runtime's list is already conservative: at most what
  // both the stored decision and the choice grant, and empty after an unsafe
  // failure, which can delete the stored decision. That list is announced as
  // it is.
  let announcedPermitted: readonly string[] | undefined;
  const correctedTransitions = new Set<string>();
  const keptPurposes = (): readonly string[] => {
    const snapshot = client.getSnapshot();
    const { pendingGrant } = snapshot;
    if (
      reconcileFeed === undefined ||
      pendingGrant?.phase !== "broadcast" ||
      correctedTransitions.has(pendingGrant.transitionId)
    ) {
      return [];
    }
    const granted = grantedWithRequirements(snapshot);
    return (announcedPermitted ?? []).filter((purposeId) =>
      granted.includes(purposeId),
    );
  };
  // While a choice that refuses part of what the start restored applies, the
  // client counts the restored grant as not activated, with none pending.
  const choiceApplying = (): boolean => {
    const { grantActivation, pendingGrant } = client.getSnapshot();
    return grantActivation === "pending" && !pendingGrant;
  };
  const announcePermitted = (): void => {
    // A client that has not read the store announces nothing, whatever it
    // started from.
    if (promptHeldBack()) return;
    const previous = announcedPermitted;
    // While a choice is applied, only what it turns off is announced.
    const applying = choiceApplying();
    if (applying && !previous) return;
    const kept = withoutPermitted(keptPurposes());
    let permittedPurposeIds =
      kept.length === 0
        ? permittedNow()
        : Object.freeze([...permittedNow(), ...kept].sort());
    if (applying) {
      permittedPurposeIds = Object.freeze(
        permittedPurposeIds.filter((id) => previous?.includes(id)),
      );
    }
    if (
      previous?.length === permittedPurposeIds.length &&
      previous.every(
        (purposeId, index) => purposeId === permittedPurposeIds[index],
      )
    ) {
      return;
    }
    announcedPermitted = permittedPurposeIds;
    // What a purpose that is not permitted wrote is gone before each change
    // is announced, the restored one included, so no listener sees it.
    deleteUnpermittedStores();
    const View = resolvedDocument.defaultView;
    if (View === null) return;
    resolvedDocument.dispatchEvent(
      new View.CustomEvent<OpenCookieChangeDetail>(OPENCOOKIE_CHANGE_EVENT, {
        detail: Object.freeze({
          permitted: permittedPurposeIds,
          restored: previous === undefined,
          revoked: Object.freeze(
            (previous ?? []).filter(
              (purposeId) => !permittedPurposeIds.includes(purposeId),
            ),
          ),
        }),
      }),
    );
  };
  // A site's own "Cookie settings" link, on any entry point and added at any
  // time, opens the choices through the same path as the launcher. It listens
  // in the capture phase, so a client-side router that handles link clicks on
  // document, registered earlier, sees the default already prevented. It works
  // once the stored choice is read, also while that choice is being announced.
  const openFromLink = (event: Event): void => {
    const link = (event.target as Element | null)?.closest<HTMLElement>(
      "[data-oc-open-preferences]",
    );
    if (link && (restoreWait ?? renderedPrompt) !== undefined) {
      event.preventDefault();
      openSettingsFrom(link);
    }
  };
  resolvedDocument.addEventListener("click", openFromLink, true);
  // The channel can arrive before the other tab's write is visible. Keep
  // adopting for up to 2 s. When the window ends, reload only if this tab
  // still holds a record it cannot take. A store left unchanged, including
  // another install's announcement, never reloads. A choice of this tab's
  // own moves the identity and ends the window without a reload.
  const CONVERGENCE_CHECKS = 8;
  const CONVERGENCE_INTERVAL_MS = 250;
  let convergenceTimer: number | undefined;
  let convergenceGeneration = 0;
  let pendingAdoptions = 0;
  let windowClosed = false;
  let lastAdoption: "adopted" | "unchanged" | "unavailable" | undefined;
  const clearConvergenceTimer = (): void => {
    if (convergenceTimer === undefined) return;
    resolvedDocument.defaultView?.clearTimeout(convergenceTimer);
    convergenceTimer = undefined;
  };
  const reloadForElsewhere = (): void => {
    resolvedDocument.defaultView?.location.reload();
  };
  const convergencePending = (generation: number, before: string): boolean =>
    !destroyed &&
    generation === convergenceGeneration &&
    decisionIdentity() === before;
  const endConvergence = (generation: number): void => {
    if (generation !== convergenceGeneration) return;
    clearConvergenceTimer();
    convergenceGeneration += 1;
  };
  const reloadFromConvergence = (generation: number): void => {
    if (generation !== convergenceGeneration) return;
    endConvergence(generation);
    reloadForElsewhere();
  };
  const finishConvergenceWindow = (
    generation: number,
    before: string,
  ): void => {
    if (!convergencePending(generation, before) || pendingAdoptions > 0) {
      return;
    }
    // A stuck grant, or a record from another policy version. "unchanged"
    // never reloads, and a tab with no record keeps what it has.
    if (lastAdoption === "unavailable" && before !== "") {
      reloadFromConvergence(generation);
      return;
    }
    endConvergence(generation);
  };
  const applyAnnouncedDecision = (generation: number, before: string): void => {
    if (!convergencePending(generation, before)) return;
    if (onDecisionElsewhere !== undefined) {
      onDecisionElsewhere();
      return;
    }
    // A hand-wired client has no storage watch. Every result retries through
    // the window. Only its end reloads, and only for a record still held.
    const adopt = client.adoptStoredDecision;
    if (adopt === undefined) {
      reloadFromConvergence(generation);
      return;
    }
    pendingAdoptions += 1;
    void adopt().then(
      (result) => {
        if (generation !== convergenceGeneration) return;
        pendingAdoptions -= 1;
        lastAdoption = result;
        if (windowClosed) finishConvergenceWindow(generation, before);
      },
      () => {
        if (generation === convergenceGeneration) pendingAdoptions -= 1;
        // A rejected read still reloads, as it did before the retries.
        if (convergencePending(generation, before)) {
          reloadFromConvergence(generation);
        }
      },
    );
  };
  const convergeOnAnnouncedDecision = (): void => {
    clearConvergenceTimer();
    convergenceGeneration += 1;
    const generation = convergenceGeneration;
    const before = decisionIdentity();
    pendingAdoptions = 0;
    windowClosed = false;
    lastAdoption = undefined;
    applyAnnouncedDecision(generation, before);
    let checks = 0;
    const checkAgain = (): void => {
      convergenceTimer = undefined;
      if (!convergencePending(generation, before)) return;
      checks += 1;
      if (checks >= CONVERGENCE_CHECKS) {
        windowClosed = true;
        finishConvergenceWindow(generation, before);
        return;
      }
      applyAnnouncedDecision(generation, before);
      if (!convergencePending(generation, before)) return;
      convergenceTimer = resolvedDocument.defaultView?.setTimeout(
        checkAgain,
        CONVERGENCE_INTERVAL_MS,
      );
    };
    if (!convergencePending(generation, before)) return;
    convergenceTimer = resolvedDocument.defaultView?.setTimeout(
      checkAgain,
      CONVERGENCE_INTERVAL_MS,
    );
  };
  if (decisionChannel !== undefined) {
    decisionChannel.onmessage = (event: MessageEvent) => {
      if (destroyed || event.data === decisionIdentity()) return;
      if (typeof event.data === "string") heardDecisions.add(event.data);
      convergeOnAnnouncedDecision();
    };
  }
  // What the page permits and allows before its first read: what a client
  // created with an initial record starts from, and nothing otherwise.
  const startPermitted = permittedNow();
  let allowedWhenStored = allowedResources(client);
  let permittedWhenStored = startPermitted;
  // A decision shown as read back from the store has no persistence status:
  // an adopted grant that could not activate settles to what the store
  // holds, as a fresh read shows it. A choice under way waits, as a pending or
  // failed write does.
  const unstored = (): boolean =>
    choiceApplying() ||
    (client.getSnapshot().lastPersistenceStatus ?? "confirmed") !== "confirmed";
  // While a choice is not stored, or the start not judged, what the page
  // allowed before stays part of what the next stored decision is compared
  // against.
  const noteStored = (): void => {
    if (narrowedStartJudged && !unstored()) {
      allowedWhenStored = permittedWhenStored = [];
    }
    allowedWhenStored = allowedWhenStored.concat(allowedResources(client));
    permittedWhenStored = permittedWhenStored.concat(permittedNow());
  };
  const reloadIfRevoked = (revokedPurposeIds: readonly string[]): void => {
    if (reloadRevoked !== undefined) {
      allowedWhenStored = reloadRevoked(
        client,
        resolvedDocument,
        () => allowedWhenStored,
        revokedPurposeIds,
        reloadAllowed,
      );
    }
  };
  // The first successful read, at the start or late after a failed start, can
  // leave out purposes the starting record permitted, which the page may have
  // started resources for. Those purposes are handed on as a stored decision's
  // are, on every such load. Only a reload can loop, so it is gated: once per
  // browser session for the same stored choice and the same purposes left
  // out. The starting record's identity is no part of it, as a server may make
  // one up on every load.
  let narrowing: string | undefined;
  const reloadAllowed = (): boolean => {
    if (narrowing === undefined) return true;
    try {
      const session = resolvedDocument.defaultView?.sessionStorage;
      if (session === undefined) return false;
      // Every pair this session reloaded for, one per line.
      const seen = session.getItem("opencookie.narrowed-start");
      const pairs = seen ? seen.split("\n") : [];
      if (pairs.includes(narrowing)) return false;
      session.setItem(
        "opencookie.narrowed-start",
        [...pairs, narrowing].join("\n"),
      );
      return true;
    } catch {
      return false;
    }
  };
  registerReloadGate?.(reloadAllowed);
  // The narrowed start is judged once per mount: after the first successful
  // read, once no grant that read loaded is pending. A choice made through the
  // mount before that is a stored decision, and nothing is noticed. Nor is
  // anything while a choice is not stored: a reload would lose it.
  const judgeNarrowedStart = (): void => {
    if (narrowedStartJudged || !firstReadDone || destroyed) return;
    if (choicesRunning > 0 || loadedGrantPending() || choiceApplying()) return;
    narrowedStartJudged = true;
    const revoked = unstored() ? [] : withoutPermitted(startPermitted);
    if (revoked.length > 0) {
      narrowing = `${decisionIdentity()}|${[...revoked].sort().join(",")}`;
      try {
        (onDecisionStored ?? reloadIfRevoked)(revoked);
      } finally {
        narrowing = undefined;
      }
    }
    noteStored();
  };
  // A grant that is stored is reconciled once it is no longer pending, so an
  // effect for the pending grant's own transition is the client's correction.
  reconcileFeed?.((effect) => {
    if (
      destroyed ||
      client.getSnapshot().pendingGrant?.transitionId !== effect.transitionId
    ) {
      return;
    }
    correctedTransitions.add(effect.transitionId);
    if (restored) announcePermitted();
  });
  const unsubscribe = client.subscribe(() => {
    if (awaitingRead && !promptHeldBack()) {
      // The late read settles like a start. It is announced as a change but
      // not sent to other tabs, which hold the record already, and it is no
      // choice made here, so no hook runs. That holds for a grant it resumes
      // too, once it activates. A refusal made while that grant is pending is
      // a choice, and is sent and hooked. A grant it shows pending is one the
      // page loaded with, and keeps its storage while it is pending.
      awaitingRead = false;
      settlingRead = true;
      firstReadDone = true;
      announcedDecision = decisionIdentity();
      noteLoadedGrant();
      if (!destroyed) deleteUnpermittedStores();
    }
    if (settlingRead) {
      if (choiceApplying()) {
        // A choice replaces what the read restored. The site's ports may have
        // heard that grant, so what it allowed counts, though it is neither
        // announced nor sent.
        noteStored();
      } else if (!loadedGrantPending()) {
        // A grant the late read resumed has activated. As at a start, its
        // activation is neither sent to other tabs nor handed to a hook.
        if (client.getSnapshot().grantActivation === "active") {
          announcedDecision = decisionIdentity();
        }
        // The restored grant has activated, or failed and been replaced, or
        // the read restored none. What it allows is what the next decision
        // is compared against.
        settlingRead = false;
        // The late read is judged on what it settled to, not on the grant it
        // restores while that is pending.
        judgeNarrowedStart();
        noteStored();
        if (!destroyed) deleteUnpermittedStores();
      }
    } else {
      // A start whose restore was still pending is judged once it settles.
      judgeNarrowedStart();
    }
    // Until the page has loaded, a pending grant is one it loaded with.
    if (!restored) noteLoadedGrant();
    render();
    if (restored) {
      announcePermitted();
      reviewKept();
    }
    if (unstored()) return;
    const identity = decisionIdentity();
    if (identity === announcedDecision) return;
    announcedDecision = identity;
    if (!restored) return;
    // An identity another tab announced is not posted again. Any other
    // identity, including a decision made here during that adoption, is.
    if (!heardDecisions.has(identity)) decisionChannel?.postMessage(identity);
    const revoked = withoutPermitted(permittedWhenStored);
    permittedWhenStored = permittedNow();
    // Once the decision is stored, the purposes it leaves out lose what
    // their vendors wrote while they stopped, and what a refusal that left
    // the announced list as it was never deleted.
    deleteUnpermittedStores();
    (onDecisionStored ?? reloadIfRevoked)(revoked);
  });
  const ready = client.initialize().then(
    () => {
      noteLoadedGrant();
      // A choice that ended the start left what it restored unpublished. That
      // is no new decision, should the client reject the choice.
      if (choiceApplying()) announcedDecision = decisionIdentity();
      restored = true;
      firstReadDone = true;
      judgeNarrowedStart();
      noteStored();
      if (renderedPrompt === undefined) render();
      focusFirstVisitBar();
      if (!destroyed) announcePermitted();
    },
    (error: unknown) => {
      // A page that cannot read its stored decision has settled as one that
      // permits nothing, unless its client was created with an initial
      // record: the client's uninitialized snapshot still permits what that
      // record permits, so that storage is kept until a read succeeds.
      // Record the empty list as announced, with no event, so the failure
      // itself announces nothing. Until a later read succeeds, the client
      // announces nothing. That read is handled in the subscription above,
      // and a choice after it is announced and cleaned up like any other.
      // What the runtime does not permit loses its storage now.
      announcedPermitted = Object.freeze([]);
      restored = true;
      awaitingRead = true;
      if (!destroyed) deleteUnpermittedStores();
      render();
      throw error;
    },
  );

  let entryObserver: MutationObserver | undefined;
  let watchedBody: HTMLElement | null = null;
  let syncingEntry = false;
  // Under launcher: false the page's own link stands in for the button. A
  // single-page app can take that link away without a reload.
  const syncPageEntry = (): void => {
    if (
      syncingEntry ||
      destroyed ||
      ownEntryPoint === undefined ||
      !root.isConnected
    )
      return;
    syncingEntry = true;
    try {
      if (renderedPrompt !== false) return;
      const entry = ownEntryPoint(resolvedDocument);
      const launcher = surface.querySelector<HTMLElement>(
        '[data-oc-action="open"]',
      );
      if (entry !== null) {
        launcher?.remove();
        return;
      }
      if (launcher !== null) return;
      const created = button(copy.open, "open", "oc-launcher", () => {
        openSettingsFrom(created);
      });
      surface.append(created);
    } finally {
      syncingEntry = false;
    }
  };
  if (ownEntryPoint !== undefined) {
    const Observer = resolvedDocument.defaultView?.MutationObserver;
    if (Observer !== undefined) {
      const pageBody = (): HTMLBodyElement | null =>
        resolvedDocument.getElementsByTagName("body").item(0);
      const onEntryMutations = (mutations: MutationRecord[]): void => {
        if (syncingEntry || destroyed) return;
        const bodyNow = pageBody();
        if (entryObserver !== undefined && bodyNow !== watchedBody) {
          watchedBody = bodyNow;
          if (bodyNow !== null) {
            entryObserver.observe(bodyNow, {
              childList: true,
              subtree: true,
            });
          }
        }
        if (bodyNow === null || !root.isConnected) return;
        const outside = mutations.some(
          (mutation) => !root.contains(mutation.target),
        );
        if (outside) syncPageEntry();
      };
      entryObserver = new Observer(onEntryMutations);
      const body = pageBody();
      watchedBody = body;
      if (body !== null) {
        entryObserver.observe(body, { childList: true, subtree: true });
      }
      entryObserver.observe(resolvedDocument.documentElement, {
        childList: true,
      });
    }
  }

  return Object.freeze({
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      clearConvergenceTimer();
      convergenceGeneration += 1;
      entryObserver?.disconnect();
      entryObserver = undefined;
      dialog.removeEventListener("cancel", handleDialogCancel);
      dialog.removeEventListener("keydown", handleDialogTab);
      resolvedDocument.removeEventListener("click", openFromLink, true);
      unsubscribe();
      decisionChannel?.close();
      if (dialog.open) dialog.close();
      releaseBarSpace();
      root.remove();
      style.remove();
      if (
        previouslyFocused !== null &&
        "focus" in previouslyFocused &&
        previouslyFocused.isConnected
      ) {
        (previouslyFocused as HTMLElement).focus();
      }
    },
    ready,
  });
}
