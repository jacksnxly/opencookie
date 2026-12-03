import { trimCookieSpace } from "./cookie-trim.js";

/** One store an optional resource or a purpose declares it writes. */
export interface DeclaredStore {
  readonly kind: "cookie" | "local" | "session";
  /**
   * The declared name without a trailing `*`. Each `*` left inside it matches
   * any run of characters, including none.
   */
  readonly name: string;
  /**
   * A trailing `*` in the declaration: every name that starts with a match
   * of `name`.
   */
  readonly prefix: boolean;
  /**
   * The purpose whose tags write it, for a resource that serves several:
   * turning that purpose off deletes it while the resource stays allowed.
   */
  readonly purposeId?: string;
}

// An optional purpose and `=`, a kind, and a name whose first character is
// not `*`, so no declaration can match every name.
const STORE_TOKEN = /^(?:([^=\s]+)=)?(cookie|local|session):([^*\s]\S*)$/u;

/** One `kind:name` token, after an optional `purpose=`, or undefined. */
function parseStoreToken(token: string): DeclaredStore | undefined {
  const match = STORE_TOKEN.exec(token);
  if (match === null) return undefined;
  const declared = match[3] as string;
  const prefix = declared.endsWith("*");
  return {
    kind: match[2] as DeclaredStore["kind"],
    name: prefix ? declared.slice(0, -1) : declared,
    prefix,
    ...(match[1] === undefined ? {} : { purposeId: match[1] }),
  };
}

/**
 * Reads a `data-oc-stores` declaration: whitespace-separated `kind:name`
 * tokens, where each `*` after the name's first character matches any run of
 * characters and a leading `purpose=` scopes the token to one purpose. A
 * token that could match OpenCookie's own stored decision is refused, as a
 * malformed one is.
 */
export function parseDeclaredStores(value: string): readonly DeclaredStore[] {
  return value
    .split(/\s+/u)
    .filter((token) => token !== "")
    .map((token) => {
      const store = parseStoreToken(token);
      if (store === undefined) {
        throw new TypeError(
          `data-oc-stores cannot declare "${token}": use cookie:, local: or session: and a name that does not start with *, optionally after a purpose and =.`,
        );
      }
      if (couldMatchDecision(store, undefined)) {
        throw decisionRefusal("data-oc-stores", token);
      }
      return store;
    });
}

// A cookie name can start with one prefix a browser enforces, `__Host-` or
// `__Secure-`. Browsers match them ASCII case-insensitively (rfc6265bis,
// section 5.6), so a letter such as U+017F does not stand in for `s`; the
// rest of a name stays case-sensitive.
const COOKIE_PREFIX = /^__(?:[Hh][Oo][Ss][Tt]|[Ss][Ee][Cc][Uu][Rr][Ee])-/u;

/** `name` without one leading `__Host-` or `__Secure-`. */
function withoutCookiePrefix(name: string): string {
  return name.replace(COOKIE_PREFIX, "");
}

// OpenCookie keeps its decision under names of its own: `opencookie.consent`
// in Web Storage by default, the drop-in's cookie `opencookie-consent`, and
// a secure cookie such as `__Host-opencookie-consent`. Any name that starts
// with `opencookie`, itself or after one leading `__Host-` or `__Secure-`,
// is taken as one of them.
function isOwnName(name: string): boolean {
  return withoutCookiePrefix(name).startsWith("opencookie");
}

function decisionRefusal(option: string, token: unknown): TypeError {
  return new TypeError(
    `${option} cannot declare "${String(token)}": it could match OpenCookie's own stored decision.`,
  );
}

// Deleting the stored decision would erase a refusal and ask the visitor
// again. A declaration could match it when its name is one of OpenCookie's
// own, when the text before its first `*`, itself or after one leading
// `__Host-` or `__Secure-`, could start `opencookie`, or when it matches
// `decisionKey`, the key a bootstrap's `storageKey` names, whatever its kind.
// A broad pattern such as `_*` is not refused: no cleanup deletes
// OpenCookie's own names.
function couldMatchDecision(
  store: DeclaredStore,
  decisionKey: string | undefined,
): boolean {
  const [first = ""] = store.name.split("*");
  return (
    isOwnName(first) ||
    ((store.prefix || first !== store.name) &&
      [first, withoutCookiePrefix(first)].some((head) =>
        "opencookie".startsWith(head),
      )) ||
    (decisionKey !== undefined && matches(store, decisionKey))
  );
}

/**
 * Reads a `purposeStores` option against the policy's purposes: each key is a
 * purpose, and each of its tokens a `kind:name` as `data-oc-stores` takes it,
 * without a `purpose=` prefix and with a name that cannot match OpenCookie's
 * own stored decision, under `decisionKey` when the caller knows it. Anything
 * else is refused with a TypeError.
 */
export function parsePurposeStores(
  purposeStores: Readonly<Record<string, readonly string[]>>,
  purposeIds: readonly string[],
  decisionKey?: string,
): ReadonlyMap<string, readonly DeclaredStore[]> {
  // Only a plain object is keyed by purpose: a Map, an array or a primitive
  // would be read by its indexes, or not at all.
  const shape: unknown = purposeStores;
  const prototype: unknown =
    typeof shape === "object" && shape !== null
      ? Object.getPrototypeOf(shape)
      : undefined;
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError("purposeStores must be an object keyed by purpose.");
  }
  const parsed = new Map<string, readonly DeclaredStore[]>();
  for (const [purposeId, tokens] of Object.entries(purposeStores)) {
    if (!purposeIds.includes(purposeId)) {
      throw new TypeError("purposeStores must name purposes of the policy.");
    }
    if (!Array.isArray(tokens) || tokens.length === 0) {
      throw new TypeError(
        "purposeStores must declare at least one store for each purpose it names.",
      );
    }
    const stores = tokens.map((token: unknown) => {
      const store =
        typeof token === "string" ? parseStoreToken(token) : undefined;
      if (store === undefined) {
        throw new TypeError(
          `purposeStores cannot declare "${String(token)}": use cookie:, local: or session: and a name that does not start with *.`,
        );
      }
      if (store.purposeId !== undefined) {
        throw new TypeError(
          "purposeStores declares a store without a purpose= prefix; the key names the purpose.",
        );
      }
      if (couldMatchDecision(store, decisionKey)) {
        throw decisionRefusal("purposeStores", token);
      }
      return store;
    });
    parsed.set(purposeId, stores);
  }
  return parsed;
}

// Each `*` matches any run of characters, including none, and the match is
// against the whole name: it starts with the text before the first `*`, ends
// with the text after the last, and holds the runs between them in order.
// Taking each run at its first fit leaves the most room for the next ones.
function matches(store: DeclaredStore, name: string): boolean {
  const [first = "", ...runs] = store.name.split("*");
  if (store.prefix) runs.push("");
  const last = runs.pop();
  if (last === undefined) return name === first;
  if (
    name.length < first.length + last.length ||
    !name.startsWith(first) ||
    !name.endsWith(last)
  ) {
    return false;
  }
  const end = name.length - last.length;
  let position = first.length;
  for (const run of runs) {
    const index = name.indexOf(run, position);
    if (index < 0 || index + run.length > end) return false;
    position = index + run.length;
  }
  return true;
}

const cookieNames = (document: Document): readonly string[] =>
  document.cookie
    .split(";")
    .map((pair) => trimCookieSpace(pair.split("=")[0] ?? ""))
    .filter((name) => name !== "");

// A cookie is deleted by rewriting its exact identity, name, domain and
// path, with Max-Age=0. Script cannot read a cookie's domain or path, so every
// identity that is visible from this URL is rewritten: host-only and each
// parent domain, crossed with every path prefix of the current path. A
// browser refuses a top-level label and the parts of an IP address as a
// domain (RFC 6265 5.1.3 and 5.3), so those are never written.
function deleteCookie(document: Document, name: string): void {
  const { hostname, pathname, protocol } = document.location;
  const secure = protocol === "https:" ? "; Secure" : "";
  if (name.startsWith("__Host-")) {
    document.cookie = `${name}=; Max-Age=0; Path=/${secure}`;
    return;
  }
  const labels = hostname.split(".");
  // A URL's IPv4 host is always dotted decimal digits.
  const accepted = /^[\d.]+$/u.test(hostname) ? 1 : labels.length - 1 || 1;
  const domains = [
    "",
    ...labels
      .slice(0, accepted)
      .map((_, index) => `; Domain=${labels.slice(index).join(".")}`),
  ];
  const paths = ["/"];
  let path = "";
  for (const segment of pathname.split("/").filter((part) => part !== "")) {
    path += `/${segment}`;
    paths.push(path, `${path}/`);
  }
  for (const domain of domains) {
    for (const cookiePath of paths) {
      document.cookie = `${name}=; Max-Age=0; Path=${cookiePath}${domain}${secure}`;
    }
  }
}

/**
 * Whether a cookie name or Web Storage key is kept. Given the purpose of the
 * store that matches it, when the store is scoped to one, so a keep can tell a
 * refused purpose's store from an allowed one's.
 */
type StoreKeep = (name: string, purposeId?: string) => boolean;

// One store deletes `name` when it matches and `keep` does not hold it for the
// store's purpose: a name that a store `keep` refuses is deleted even when
// another store that matches it would keep it.
function deletes(store: DeclaredStore, name: string, keep: StoreKeep): boolean {
  return matches(store, name) && !keep(name, store.purposeId);
}

function deleteStorage(
  read: () => Storage | undefined,
  stores: readonly DeclaredStore[],
  keep: StoreKeep,
): void {
  // An undeclared kind is never opened: the decision store resolves its own
  // Web Storage handle once, and this must not add reads to it.
  if (stores.length === 0) return;
  let storage: Storage | undefined;
  try {
    storage = read();
  } catch {
    // Storage the page cannot open holds nothing it could have written.
    return;
  }
  if (storage === undefined) return;
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key !== null && stores.some((store) => deletes(store, key, keep))) {
      keys.push(key);
    }
  }
  for (const key of keys) storage.removeItem(key);
}

/**
 * Deletes `stores`, which the resource or purpose named by `label` declares,
 * except OpenCookie's own names, where it keeps its decision, and a cookie
 * name or Web Storage key that `keep` holds: whatever pattern matches those,
 * they are kept. It deletes only what script can reach: not HttpOnly or
 * third-party cookies, and not data already sent. A declared cookie still
 * visible afterwards, other than one it keeps, is reported by throwing.
 */
export function deleteStores(
  document: Document,
  stores: readonly DeclaredStore[],
  label: string,
  keep: StoreKeep = () => false,
): void {
  const kept: StoreKeep = (name, purposeId) =>
    isOwnName(name) || keep(name, purposeId);
  const ofKind = (kind: DeclaredStore["kind"]) =>
    stores.filter((store) => store.kind === kind);
  const cookies = ofKind("cookie");
  const declaredCookies = (): readonly string[] =>
    cookies.length === 0
      ? []
      : cookieNames(document).filter((name) =>
          cookies.some((store) => deletes(store, name, kept)),
        );
  for (const name of declaredCookies()) deleteCookie(document, name);
  const view = document.defaultView;
  deleteStorage(() => view?.localStorage, ofKind("local"), kept);
  deleteStorage(() => view?.sessionStorage, ofKind("session"), kept);
  const remaining = declaredCookies();
  if (remaining.length > 0) {
    throw new Error(
      `Declared cookies for ${label} could not be deleted: ${remaining.join(", ")}.`,
    );
  }
}

/**
 * What the browser runtime adds to the options of each script and iframe
 * controller it creates: a cookie name or Web Storage key their cleanup
 * keeps, such as a key the client's own store keeps its decision under. The
 * public option types leave it out. @internal
 */
export interface VanillaControllerKeep {
  readonly keepStorageName?: StoreKeep | undefined;
}

/**
 * Deletes the storage that `elements` of one resource declare with
 * `data-oc-stores`, or with `purposeIds`, only what is scoped to one of those
 * purposes, as {@link deleteStores} does, keeping what `keep` holds.
 */
export function deleteDeclaredStorage(
  document: Document,
  elements: readonly HTMLElement[],
  resourceId: string,
  purposeIds?: readonly string[],
  keep?: StoreKeep,
): void {
  deleteStores(
    document,
    elements
      .flatMap((element) =>
        parseDeclaredStores(element.dataset["ocStores"] ?? ""),
      )
      .filter(
        ({ purposeId }) =>
          purposeIds === undefined ||
          (purposeId !== undefined && purposeIds.includes(purposeId)),
      ),
    resourceId,
    keep,
  );
}
