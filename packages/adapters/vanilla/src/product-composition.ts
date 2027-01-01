import type {
  VanillaBrowserProduct,
  VanillaBrowserRefreshLifecycle,
} from "./browser-runtime.js";

/**
 * Core-free product-composition seam shared by the generic and auto
 * bootstrap preparations. It owns the browser-facing composition contract:
 * current-access reconciliation hand-off and the refresh lifecycle every
 * product derives from its client. The browser runtime stays core-agnostic and
 * receives this composition by injection.
 *
 * @internal
 */
export interface VanillaProductCompositionOptions {
  readonly client: VanillaBrowserProduct[0];
  readonly enforceCurrentAccess: () => Promise<void>;
  readonly now: (minimum?: number) => number;
}

/** Default lifetime shared with the classic-script storage adapter. @internal */
export const DEFAULT_CONSENT_DURATION_MS = 180 * 24 * 60 * 60 * 1000;

/** Monotonic fallback sequence that can outlive individual mounts. @internal */
export function createBrowserIdFallbackSequence(): () => number {
  let sequence = 0;
  return () => ++sequence;
}

/** Browser identifier source shared by generic and auto preparation. @internal */
export function defaultBrowserIdGenerator(
  document: Document,
  now: () => number,
  nextFallbackSequence = createBrowserIdFallbackSequence(),
): (kind: "record" | "transition") => string {
  return (kind) => {
    const crypto = document.defaultView?.crypto as
      { readonly randomUUID?: () => string } | undefined;
    const uuid = crypto?.randomUUID?.();
    return `${kind}-${uuid === undefined ? `${String(now())}-${String(nextFallbackSequence())}` : uuid}`;
  };
}

/** The default Web Storage, with a read for watching it. @internal */
export interface DefaultBrowserStorage extends Pick<
  Storage,
  "getItem" | "removeItem" | "setItem"
> {
  /** Keeps the decision key out of vendor cleanup. */
  readonly keepStorageName: (name: string, key: string) => boolean;
  /**
   * Reads a key without permitting a write, so watching storage never lets the
   * store write over a value it has not read. Undefined if unreadable.
   */
  readonly peek: (key: string) => string | null | undefined;
}

/** Only the envelope and decision values identify grants. Core validates the record. */
function grants(value: string): boolean {
  try {
    const choice = JSON.parse(value) as {
      pendingGrant?: unknown;
      stagedGrant?: unknown;
      record: { decisions: Record<string, string> };
    };
    return !!(
      choice.pendingGrant ||
      choice.stagedGrant ||
      Object.values(choice.record.decisions).includes("granted")
    );
  } catch {
    return false;
  }
}

/**
 * Lazy Web Storage default. A refusal that Web Storage does not take goes into
 * a cookie, on HTTPS only. Its `__Host-` name keeps other hosts out, the port
 * in it keeps two ports from sharing one, and as a name of OpenCookie's own no
 * vendor cleanup deletes it. Another port could still write it, but a cookie
 * that grants is never written nor read, so it can only forbid. @internal
 */
export function defaultBrowserStorage(
  document: Document,
): DefaultBrowserStorage {
  let resolvedStorage: Storage | undefined;
  // The entry the last read found. Undefined: no read permits a write.
  let predecessor: string | null | undefined;
  const storage = (): Storage => {
    resolvedStorage ??= document.defaultView?.localStorage;
    if (resolvedStorage === undefined) {
      throw new Error("Browser local storage is unavailable.");
    }
    return resolvedStorage;
  };
  // A document without a window has neither storage nor an address.
  const location = document.defaultView?.location;
  const secure = location?.protocol === "https:";
  const cookiePrefix = (key: string) => {
    try {
      return `__Host-opencookie-refusal${location?.port ?? ""}.${encodeURIComponent(key)}=`;
    } catch {
      // Web Storage accepts unpaired surrogates, which have no URI encoding.
      return "";
    }
  };
  // One host and one path: the name can occur only once. Chromium shows it on
  // http://localhost too, which is another origin.
  const readCookie = (key: string): string | undefined => {
    const prefix = cookiePrefix(key);
    return secure && prefix
      ? document.cookie
          .split("; ")
          .find((entry) => entry.startsWith(prefix))
          ?.slice(prefix.length)
      : undefined;
  };
  const writeCookie = (key: string, encoded: string, age: number): void => {
    const prefix = cookiePrefix(key);
    if (prefix)
      document.cookie = `${prefix}${encoded}; Path=/; Secure; SameSite=Lax; Max-Age=${String(age)}`;
  };
  const readRefusal = (key: string): string | null => {
    const refusal = decodeURIComponent(readCookie(key) ?? "");
    return grants(refusal) ? null : refusal || null;
  };
  return Object.freeze({
    keepStorageName: (name: string, key: string) => name === key,
    getItem: (key: string) => {
      predecessor = undefined;
      const local = storage().getItem(key);
      const value = local ?? readRefusal(key);
      predecessor = local;
      return value;
    },
    removeItem: (key: string) => {
      predecessor = undefined;
      storage().removeItem(key);
      if (readCookie(key)) writeCookie(key, "", 0);
    },
    setItem: (key: string, value: string) => {
      const previous = predecessor;
      predecessor = undefined;
      if (previous === undefined) {
        throw new Error(
          "Browser local storage must be read successfully before it is changed.",
        );
      }
      try {
        // Local choices take priority. Clearing here could erase another tab’s newer refusal.
        storage().setItem(key, value);
      } catch (error) {
        if (!secure || grants(value)) throw error;
        const encoded = encodeURIComponent(value);
        writeCookie(key, encoded, 34_560_000);
        // The older choice goes only once the cookie holds the refusal, and
        // only if no other tab has stored a choice meanwhile. The cookie
        // stays in any case: it can only forbid.
        if (readCookie(key) !== encoded || storage().getItem(key) !== previous)
          throw error;
        storage().removeItem(key);
      }
    },
    peek: (key: string) => {
      try {
        return storage().getItem(key) ?? readRefusal(key);
      } catch {
        return undefined;
      }
    },
  });
}

/** Browser wall clock advanced by elapsed time and explicit record floors. @internal */
export function createVanillaBrowserClock(
  document: Document,
  now: () => number,
): (minimum?: number) => number {
  const performance = document.defaultView?.performance;
  let previousElapsed: number | undefined;
  let logicalNow: number | undefined;

  return function (this: unknown, minimum = 0): number {
    const wallNow = Reflect.apply(now, this, []);
    let elapsedNow: number | undefined;
    try {
      const observed = performance?.now();
      if (typeof observed === "number" && observed >= 0) {
        const wholeMilliseconds = Math.floor(observed);
        if (Number.isSafeInteger(wholeMilliseconds)) {
          elapsedNow = wholeMilliseconds;
        }
      }
    } catch {
      elapsedNow = undefined;
    }

    const elapsedSincePrevious =
      elapsedNow !== undefined &&
      previousElapsed !== undefined &&
      elapsedNow >= previousElapsed
        ? elapsedNow - previousElapsed
        : 0;
    if (logicalNow !== undefined) {
      logicalNow = Math.max(
        logicalNow + elapsedSincePrevious,
        wallNow,
        minimum,
      );
    } else if (minimum > wallNow) {
      logicalNow = minimum + elapsedSincePrevious;
    }
    if (elapsedNow !== undefined) previousElapsed = elapsedNow;
    return logicalNow ?? Math.max(wallNow, minimum);
  };
}

function refreshLifecycleFor(
  client: VanillaBrowserProduct[0],
  now: (minimum?: number) => number,
): VanillaBrowserRefreshLifecycle {
  return {
    now: () => {
      const record = client.getSnapshot().record;
      return now(record?.withdrawnAt ?? record?.decidedAt ?? 0);
    },
    refresh: async () => {
      await client.refresh();
    },
    refreshAt: () => {
      const snapshot = client.getSnapshot();
      const reconciliationStatus =
        snapshot.runtime.policyReconciliation?.status;
      const accessStatus = snapshot.runtime.accessConsent.status;
      const refreshable =
        (reconciliationStatus === "current" && accessStatus === "active") ||
        (reconciliationStatus === "requires-reconsent" &&
          accessStatus === "requires-reconsent");
      return refreshable ? snapshot.record?.expiresAt : undefined;
    },
  };
}

/** Composes one product for the shared browser lifecycle owner. @internal */
export function composeVanillaProduct(
  options: VanillaProductCompositionOptions,
): VanillaBrowserProduct {
  return [
    options.client,
    options.enforceCurrentAccess,
    refreshLifecycleFor(options.client, options.now),
  ];
}
