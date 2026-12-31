import { createBlockedIframeController } from "./iframe-blocking.js";
import {
  mountOpenCookieHost,
  type VanillaCategoryDependencyResolver,
  type MountedOpenCookie,
  type VanillaCategorySelectionResolver,
  type VanillaOpenCookieCopy,
  type VanillaOpenCookieMountOptions,
  type VanillaPolicyPresentationResolver,
  type VanillaOwnEntryPoint,
  type VanillaPolicyTextResolver,
  type VanillaPurposeDependencyResolver,
} from "./mount.js";
import {
  assertDelayedStart,
  createBlockedScriptController,
  VANILLA_INTERACTIONS,
  type VanillaScriptStart,
} from "./script-blocking.js";
import { enforcementResult, requiredIdentifier } from "./runtime-guards.js";
import {
  deleteDeclaredStorage,
  type VanillaControllerKeep,
} from "./storage-cleanup.js";

/** Selector shared with strict static browser bindings. @internal */
export const VANILLA_DECLARATIVE_RESOURCE_SELECTOR =
  "script[data-oc-resource],iframe[data-oc-resource],template[data-oc-iframe][data-oc-resource]";
const MAX_BROWSER_TIMER_DELAY_MS = 2_147_483_647;

type BrowserClient = VanillaOpenCookieMountOptions["client"];
type BrowserEnforcementResult = Awaited<
  ReturnType<ReturnType<typeof createBlockedScriptController>["block"]>
>;

type RefreshObservation = readonly [
  deadline: number | undefined,
  explicitRetry: boolean,
  generation: number,
  key: string | undefined,
  observedAt: number | undefined,
];

/** One canonical declarative browser resource. @internal */
export interface VanillaDeclarativeResource {
  readonly controllerCategory?: string;
  readonly purposeIds: readonly string[];
  /** Present when the markup lists several purposes and matches any. */
  readonly purposeMatch?: "any";
  readonly resourceId: string;
  readonly serviceId: string;
}

/** One combined script and iframe browser controller. @internal */
export type VanillaResourceController = ReturnType<
  typeof createBlockedScriptController
>;

/** Destruction-aware operations made available to product composition. @internal */
export interface VanillaBrowserProductContext {
  readonly controllers: Readonly<Record<string, VanillaResourceController>>;
  /**
   * Hands the mounted host one reconcile effect of the client. A product that
   * creates the client passes every effect, before it enforces the effect
   * where it orders the two.
   */
  readonly reconciled: (effect: {
    readonly runtime: { readonly permittedPurposeIds: readonly string[] };
    readonly transitionId: string;
  }) => void;
  readonly runWhileActive: (operation: () => Promise<void>) => Promise<void>;
}

/** Product-owned observation used by the shared browser lifecycle. @internal */
export interface VanillaBrowserRefreshLifecycle {
  readonly now: () => number;
  readonly refresh: () => Promise<void>;
  readonly refreshAt: () => number | undefined;
}

/** Product callbacks consumed by the shared browser lifecycle. @internal */
export type VanillaBrowserProduct = readonly [
  client: BrowserClient,
  reconcileCurrent: () => Promise<void>,
  refreshLifecycle: VanillaBrowserRefreshLifecycle,
];

/** Product preparation completed after browser controllers exist. @internal */
export type VanillaBrowserProductPreparation = (
  context: VanillaBrowserProductContext,
) => VanillaBrowserProduct;

/** Core-agnostic inputs for the shared browser lifecycle. @internal */
export interface VanillaBrowserRuntimeOptions {
  readonly categoryDependencyResolver: VanillaCategoryDependencyResolver;
  /**
   * The runtime state the product starts resources by, for a product that
   * checks each start itself: a grant that is read back and still pending in
   * its broadcast phase counts by its own plan. A destroy keeps what a
   * resource declares by it. It must not throw for a destroyed mount, and one
   * that throws allows nothing. Without it the client's snapshot decides.
   */
  readonly currentAuthority?:
    | (() => {
        readonly allowedResourceIds: readonly string[];
        readonly permittedPurposeIds: readonly string[];
      })
    | undefined;
  readonly assertResourceStartAllowed?:
    ((resourceId: string) => void) | undefined;
  readonly beforeResourceReconciliation?: (() => Promise<void>) | undefined;
  readonly copy?: Partial<VanillaOpenCookieCopy> | undefined;
  readonly links?: VanillaOpenCookieMountOptions["links"] | undefined;
  readonly declarativeResources?:
    readonly VanillaDeclarativeResource[] | undefined;
  readonly document: Document;
  readonly categoryResolver: VanillaCategorySelectionResolver;
  /**
   * A cookie name or Web Storage key that no cleanup deletes, neither the
   * `purposeStores` pass nor a resource's `data-oc-stores`, such as a key the
   * client's own store keeps its decision under.
   */
  readonly keepStorageName?: ((name: string) => boolean) | undefined;
  readonly knownPurposeIds: ReadonlySet<string>;
  readonly nonce?: string | undefined;
  readonly onError?: ((error: unknown) => void) | undefined;
  /**
   * Settles when presentation may begin. Without it the host mounts at once;
   * with it the denied-state kernel exists now and the host mounts after it.
   */
  readonly presentationTurn?: Promise<unknown> | undefined;
  readonly purposeResolver: VanillaPurposeDependencyResolver;
  /** Storage each purpose's vendors write, deleted while it is not permitted. */
  readonly purposeStores?:
    VanillaOpenCookieMountOptions["purposeStores"] | undefined;
  /**
   * Reads the stored decision, to notice another tab changing it. Two reads of
   * an unchanged decision must give the same string. Null means that the store
   * is known to hold none, undefined that it cannot be read.
   */
  readonly readStoredDecision?:
    (() => Promise<string | null | undefined>) | undefined;
  /** Reloads the page; defaults to `location.reload()`. */
  readonly reload?: (() => void) | undefined;
  readonly sectionResolver: VanillaPolicyPresentationResolver;
  /** The policy's text in the copy's language; the drop-in has one language. */
  readonly textResolver?: VanillaPolicyTextResolver | undefined;
  /** The page's own entry point, where it replaces the launcher. */
  readonly ownEntryPoint?: VanillaOwnEntryPoint | undefined;
  readonly prepareProduct: (
    resources: readonly VanillaDeclarativeResource[],
  ) => VanillaBrowserProductPreparation;
  readonly validateDeclarativeResources?: (() => void) | undefined;
}

/** The mounted product exposed by the shared browser lifecycle. @internal */
export interface VanillaBrowserRuntime extends MountedOpenCookie {
  readonly client: BrowserClient;
  readonly destroyAndWait: () => Promise<void>;
}

/** Validates one declarative identifier without normalizing authored markup. @internal */
export function canonicalDeclarativeIdentifier(
  value: string,
  label: string,
): string {
  const trimmed = requiredIdentifier(value, label);
  const normalized = trimmed.normalize("NFKC").toLowerCase();
  if (normalized !== trimmed) {
    throw new TypeError(`${label} must already be lowercase and normalized.`);
  }
  return normalized;
}

function discoverDeclarativeResources(
  document: Document,
  knownPurposeIds: ReadonlySet<string>,
  report: (error: unknown) => void,
): readonly VanillaDeclarativeResource[] {
  // A bad declaration is refused and reported, and the rest still mount. Its
  // identifier is refused outright, because a controller starts every element
  // that carries it, including one declared under another purpose.
  const resources = new Map<string, VanillaDeclarativeResource>();
  const refused = new Set<string>();
  const sources = document.querySelectorAll<HTMLElement>(
    VANILLA_DECLARATIVE_RESOURCE_SELECTOR,
  );
  for (const source of sources) {
    let resourceId: string | undefined;
    try {
      resourceId = canonicalDeclarativeIdentifier(
        source.dataset["ocResource"] ?? "",
        "Declarative resource identifier",
      );
      // A container serving several purposes lists them and matches any; its
      // controller starts only elements that declare it the same way.
      const declaration = (source.dataset["ocCategory"] ?? "").trim();
      const categoryLabel = `Declarative resource ${resourceId} category`;
      const purposeIds = declaration
        .split(/\s+/u)
        .map((purposeId) =>
          canonicalDeclarativeIdentifier(purposeId, categoryLabel),
        );
      for (const purposeId of purposeIds) {
        if (!knownPurposeIds.has(purposeId)) {
          throw new TypeError(
            `Declarative resource ${resourceId} references unknown purpose ${purposeId}.`,
          );
        }
      }
      const match = source.dataset["ocMatch"];
      if (
        (match !== undefined && match !== "any") ||
        (purposeIds.length > 1 && match !== "any")
      ) {
        throw new TypeError(
          `Declarative resource ${resourceId} lists several purposes only with data-oc-match="any".`,
        );
      }
      assertDelayedStart(source, resourceId);
      const existing = resources.get(resourceId);
      if (
        existing !== undefined &&
        existing.controllerCategory !== declaration
      ) {
        throw new TypeError(
          `Declarative resource ${resourceId} must be declared the same way on every element.`,
        );
      }
      if (refused.has(resourceId)) continue;
      resources.set(resourceId, {
        controllerCategory: declaration,
        purposeIds,
        ...(purposeIds.length > 1 ? { purposeMatch: "any" as const } : {}),
        resourceId,
        serviceId: `${resourceId}-service`,
      });
    } catch (error) {
      if (resourceId !== undefined) {
        refused.add(resourceId);
        resources.delete(resourceId);
      }
      report(error);
    }
  }
  return [...resources.values()].sort((left, right) =>
    left.resourceId < right.resourceId ? -1 : 1,
  );
}

function combinedResult(
  results: readonly BrowserEnforcementResult[],
): BrowserEnforcementResult {
  return enforcementResult(
    ...results.flatMap((result) => result.irreversibleEffects),
  );
}

function combineControllers(
  controllers: readonly VanillaResourceController[],
  resourceId: string,
  assertStartAllowed?: (resourceId: string) => void,
  onScriptStarted?: (resourceId: string) => void,
): VanillaResourceController {
  return Object.freeze({
    async block() {
      return combinedResult(
        await Promise.all(controllers.map((controller) => controller.block())),
      );
    },
    async cleanup() {
      return combinedResult(
        await Promise.all(
          controllers.map((controller) => controller.cleanup()),
        ),
      );
    },
    async discover() {
      const states = (
        await Promise.all(
          controllers.map((controller) => controller.discover()),
        )
      ).filter((state) => state !== "dormant");
      if (states.length === 0) return "dormant" as const;
      if (states.every((state) => state === "active")) {
        return "active" as const;
      }
      if (states.every((state) => state === "blocked")) {
        return "blocked" as const;
      }
      return "partial" as const;
    },
    async start() {
      const result = combinedResult(
        await Promise.all(
          controllers.map((controller) => {
            assertStartAllowed?.(resourceId);
            return controller.start();
          }),
        ),
      );
      if (result.irreversibleEffects.includes("script-effects-may-persist")) {
        onScriptStarted?.(resourceId);
      }
      return result;
    },
    async stop() {
      await Promise.all(controllers.map((controller) => controller.stop()));
    },
  });
}

function containsObservedResource(
  node: Node,
  knownResourceIds: ReadonlySet<string>,
  observeEveryDeclaration: boolean,
): boolean {
  if (node.nodeType !== 1) return false;
  const element = node as Element;
  const candidates = [
    ...(element.matches(VANILLA_DECLARATIVE_RESOURCE_SELECTOR)
      ? [element]
      : []),
    ...element.querySelectorAll(VANILLA_DECLARATIVE_RESOURCE_SELECTOR),
  ];
  // An element of a foreign namespace has no dataset, and still counts.
  return candidates.some(
    (candidate) =>
      observeEveryDeclaration ||
      knownResourceIds.has(
        (candidate as HTMLElement).dataset["ocResource"] as string,
      ),
  );
}

/** Owns the browser lifecycle shared by generic and auto bootstrap. @internal */
export function createVanillaBrowserRuntime(
  options: VanillaBrowserRuntimeOptions,
): VanillaBrowserRuntime {
  const { document, nonce, onError, validateDeclarativeResources } = options;
  validateDeclarativeResources?.();
  const declarativeResources =
    options.declarativeResources ??
    discoverDeclarativeResources(
      document,
      options.knownPurposeIds,
      (error: unknown) => {
        try {
          (
            onError ??
            ((refusal: unknown) => {
              console.error(
                "OpenCookie refused a resource declaration.",
                refusal,
              );
            })
          )(error);
        } catch {
          // A caller-provided error sink cannot safely report its own failure.
        }
      },
    );
  const finishProduct = options.prepareProduct(declarativeResources);
  const AbortControllerConstructor =
    document.defaultView?.AbortController ?? AbortController;
  const resourceLifecycle = new AbortControllerConstructor();
  // Whether the visitor has pressed, typed, touched or turned the wheel since
  // this runtime started, so a script that waits for an interaction starts at
  // once after a grant that followed one, such as a press on Accept all.
  let interacted = false;
  // Scripts this page ran. Stopping one cannot unload what it already did.
  const startedScripts = new Set<string>();
  // Every element's cleanup keeps what this runtime keeps.
  const keepOptionFor = (resourceId: string): VanillaControllerKeep => ({
    keepStorageName: (name, purposeId) => {
      // The runtime's own keep (the decision keys and the first read) throws
      // as before; the error is not swallowed.
      if (options.keepStorageName?.(name) === true) return true;
      if (!destroyed) return false;
      // An allowed resource's keep that cannot be decided keeps nothing.
      try {
        return !decisionStale && resourceKept(resourceId, purposeId);
      } catch {
        return false;
      }
    },
  });
  // A script that waits with data-oc-start starts only while its resource is
  // still allowed, and then counts as a script this page ran. A withdrawal
  // shows in the client's snapshot before its stop runs; a product that
  // checks each start itself, as the browser binding does, decides instead.
  const startOption = (resourceId: string): VanillaScriptStart => ({
    interacted: () => interacted,
    signal: resourceLifecycle.signal,
    startLate: () => {
      const assertAllowed = options.assertResourceStartAllowed;
      try {
        if (destroyed) return false;
        if (assertAllowed !== undefined) {
          assertAllowed(resourceId);
        } else if (
          !client
            .getSnapshot()
            .runtime.effectiveAccess.resources.some(
              (resource) =>
                resource.resourceId === resourceId &&
                resource.access === "allowed",
            )
        ) {
          return false;
        }
      } catch {
        return false;
      }
      startedScripts.add(resourceId);
      return true;
    },
  });
  const controllers = Object.fromEntries(
    declarativeResources.map((resource) => {
      const categoryOption =
        resource.controllerCategory === undefined
          ? {}
          : { category: resource.controllerCategory };
      return [
        resource.resourceId,
        combineControllers(
          [
            createBlockedScriptController({
              ...categoryOption,
              ...keepOptionFor(resource.resourceId),
              ...startOption(resource.resourceId),
              document,
              ...(nonce === undefined ? {} : { nonce }),
              resourceId: resource.resourceId,
            }),
            createBlockedIframeController({
              ...categoryOption,
              ...keepOptionFor(resource.resourceId),
              document,
              resourceId: resource.resourceId,
              signal: resourceLifecycle.signal,
            }),
          ],
          resource.resourceId,
          options.assertResourceStartAllowed,
          (resourceId) => startedScripts.add(resourceId),
        ),
      ];
    }),
  );
  let destroyed = false;
  // A destroy is not a withdrawal. Each controller still removes the scripts it
  // inserted, but what a resource declares in data-oc-stores is kept while the
  // resource is allowed, by the evaluation that decides whether it starts, and
  // a store scoped to one purpose only while that purpose is permitted. A
  // runtime state that cannot be read allows nothing.
  let decisionStale = false;
  const resourceKept = (
    resourceId: string,
    purposeId: string | undefined,
  ): boolean => {
    try {
      const authority =
        options.currentAuthority?.() ??
        ((runtime) => ({
          allowedResourceIds: runtime.effectiveAccess.resources
            .filter(({ access }) => access === "allowed")
            .map(({ resourceId: id }) => id),
          permittedPurposeIds: runtime.permittedPurposeIds,
        }))(client.getSnapshot().runtime);
      return (
        authority.allowedResourceIds.includes(resourceId) &&
        (purposeId === undefined ||
          authority.permittedPurposeIds.includes(purposeId))
      );
    } catch {
      return false;
    }
  };
  const cleanupResources = (): Promise<void> =>
    Promise.all(
      Object.values(controllers).map((controller) => controller.cleanup()),
    ).then(() => undefined);
  const activeOperations = new Set<Promise<void>>();
  const executeWhileActive = async (
    operation: () => Promise<void>,
  ): Promise<void> => {
    if (destroyed) {
      await cleanupResources();
      return;
    }
    let operationFailed = false;
    let operationError: unknown;
    let cleanupFailed = false;
    let cleanupError: unknown;
    try {
      await operation();
    } catch (error) {
      operationFailed = true;
      operationError = error;
    } finally {
      // The public destroy callback can change this state while an operation awaits.
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
      if (destroyed) {
        try {
          await cleanupResources();
        } catch (error) {
          cleanupFailed = true;
          cleanupError = error;
        }
      }
    }
    if (operationFailed) throw operationError;
    if (cleanupFailed) throw cleanupError;
  };
  const runWhileActive = (operation: () => Promise<void>): Promise<void> => {
    const activeOperation = executeWhileActive(operation);
    activeOperations.add(activeOperation);
    void activeOperation
      .finally(() => activeOperations.delete(activeOperation))
      .catch(() => undefined);
    return activeOperation;
  };
  // Asked right before a reload for a decision; the mount answers it.
  let reloadAllowed = (): boolean => true;
  // The mounted host hears the client's reconcile effects. A failure there is
  // reported and never stops the enforcement that follows.
  let hearReconcile:
    ((effect: { readonly transitionId: string }) => void) | undefined;
  // What the page was last told to run, by a choice or by its current access.
  let permitted: readonly string[] = [];
  const [client, reconcileCurrent, refreshLifecycle] = finishProduct({
    controllers,
    reconciled: (effect) => {
      permitted = effect.runtime.permittedPurposeIds;
      try {
        hearReconcile?.(effect);
      } catch (error) {
        reportError(error);
      }
    },
    runWhileActive,
  });
  const { presentationTurn } = options;
  const permittedNow = (): readonly string[] =>
    client.getSnapshot().runtime.permittedPurposeIds;
  let mounted: MountedOpenCookie | undefined;
  const mount = (): MountedOpenCookie => {
    mounted = mountOpenCookieHost(
      {
        client,
        copy: options.copy,
        document,
        links: options.links,
        nonce,
        onError,
        purposeStores: options.purposeStores,
        keepStorageName: options.keepStorageName,
      },
      options.purposeResolver,
      options.categoryDependencyResolver,
      options.categoryResolver,
      options.sectionResolver,
      options.readStoredDecision === undefined
        ? undefined
        : () => {
            // The channel announces only a confirmed write, so compare now.
            // Storage, visibility, and bfcache keep the settle delay.
            void compareStoredDecision();
          },
      // A decision stored in this tab that turns off a script this page ran
      // reloads it, since the script cannot be unloaded (Pass B's M-C). So
      // does one that revokes a purpose of a script that stays allowed for
      // another, as a container that matches any does: the tags it started
      // for that purpose cannot be unloaded either.
      (revokedPurposeIds) => {
        if (destroyed) return;
        // What a resource declares for a purpose turned off is deleted now,
        // though the resource stays allowed for another.
        if (revokedPurposeIds.length > 0) {
          const sources = document.querySelectorAll<HTMLElement>(
            VANILLA_DECLARATIVE_RESOURCE_SELECTOR,
          );
          for (const { resourceId } of declarativeResources) {
            try {
              deleteDeclaredStorage(
                document,
                [...sources].filter(
                  (source) => source.dataset["ocResource"] === resourceId,
                ),
                resourceId,
                revokedPurposeIds,
                options.keepStorageName,
              );
            } catch (error) {
              reportError(error);
            }
          }
        }
        if (
          client
            .getSnapshot()
            .runtime.effectiveAccess.resources.some(
              (resource) =>
                startedScripts.has(resource.resourceId) &&
                (resource.access === "blocked" ||
                  declarativeResources.some(
                    ({ purposeIds, resourceId }) =>
                      resourceId === resource.resourceId &&
                      purposeIds.some((purposeId) =>
                        revokedPurposeIds.includes(purposeId),
                      ),
                  )),
            )
        ) {
          if (reloadAllowed()) reload();
        }
      },
      options.textResolver,
      options.ownEntryPoint,
      (listener) => {
        hearReconcile = listener;
      },
      undefined,
      (gate) => {
        reloadAllowed = gate;
      },
    );
    return mounted;
  };
  if (presentationTurn === undefined) mount();

  const knownResourceIds = new Set(
    declarativeResources.map((resource) => resource.resourceId),
  );
  let observer: MutationObserver | undefined;
  let reconciliationQueued = false;
  const errorReporter =
    onError ??
    ((error: unknown) => {
      console.error("OpenCookie resource reconciliation failed.", error);
    });
  const reportError = (error: unknown): void => {
    try {
      errorReporter(error);
    } catch {
      // A caller-provided error sink cannot safely report its own failure.
    }
  };
  const browserWindow = document.defaultView;
  let refreshTimer: number | undefined;
  let refreshTimerGeneration: number | undefined;
  let refreshInFlight = false;
  let refreshObservationGeneration = 0;
  let latestRefreshObservation: RefreshObservation | undefined;
  let lastAttemptedRefreshKey: string | undefined;
  let pendingRefreshObservation: RefreshObservation | undefined;
  let unsubscribeRefresh: (() => void) | undefined;
  const clearRefreshTimer = (): void => {
    if (refreshTimer === undefined) return;
    if (browserWindow !== null) browserWindow.clearTimeout(refreshTimer);
    refreshTimer = undefined;
    refreshTimerGeneration = undefined;
  };
  const observationTime = (value: number, label: string): number => {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new TypeError(`${label} must be a non-negative safe integer.`);
    }
    return value;
  };
  const ownsRefreshObservation = (observation: RefreshObservation): boolean =>
    observation[2] === refreshObservationGeneration;
  const captureRefreshObservation = (
    explicitRetry: boolean,
  ): RefreshObservation | boolean | undefined => {
    if (destroyed || browserWindow === null) {
      return undefined;
    }
    const previousGeneration = refreshObservationGeneration;
    const generation = ++refreshObservationGeneration;
    try {
      const refreshAt = refreshLifecycle.refreshAt();
      let observation: RefreshObservation;
      if (refreshAt === undefined) {
        observation = [
          undefined,
          explicitRetry,
          generation,
          undefined,
          undefined,
        ];
      } else {
        const deadline = observationTime(refreshAt, "Refresh deadline");
        observation = [
          deadline,
          explicitRetry,
          generation,
          `deadline:${String(deadline)}`,
          observationTime(refreshLifecycle.now(), "Refresh time"),
        ];
      }
      if (ownsRefreshObservation(observation)) {
        latestRefreshObservation = observation;
      }
      return observation;
    } catch (error) {
      reportError(error);
      const owned = refreshObservationGeneration === generation;
      if (owned) {
        refreshObservationGeneration = previousGeneration;
      }
      return owned;
    }
  };

  const retainRefreshObservation = (observation: RefreshObservation): void => {
    if (!ownsRefreshObservation(observation)) return;
    const [deadline, explicitRetry, generation, key, observedAt] = observation;
    const sameMaterialObservation =
      key !== undefined && key === pendingRefreshObservation?.[3];
    const retainedExplicitRetry =
      explicitRetry ||
      (sameMaterialObservation && pendingRefreshObservation?.[1] === true);
    pendingRefreshObservation = [
      deadline,
      retainedExplicitRetry,
      generation,
      key,
      observedAt,
    ];
  };

  const currentRefreshTime = (): number | undefined => {
    if (destroyed || browserWindow === null) {
      return undefined;
    }
    try {
      return observationTime(refreshLifecycle.now(), "Refresh time");
    } catch (error) {
      reportError(error);
      return undefined;
    }
  };

  const settleRefresh = (failed: boolean, error?: unknown): void => {
    if (destroyed) {
      pendingRefreshObservation = undefined;
      refreshInFlight = false;
      return;
    }
    if (failed) reportError(error);
    const retainedObservation = pendingRefreshObservation;
    pendingRefreshObservation = undefined;
    refreshInFlight = false;
    // The error callback can destroy the runtime before retained work resumes.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (destroyed) return;
    if (retainedObservation !== undefined) {
      processRefreshObservation(retainedObservation, false, true);
      return;
    }
    const capture = captureRefreshObservation(false);
    if (typeof capture === "object") {
      processRefreshObservation(capture, false, false);
    }
  };

  const startRefresh = (observation: RefreshObservation): void => {
    const key = observation[3];
    if (
      destroyed ||
      key === undefined ||
      !ownsRefreshObservation(observation)
    ) {
      return;
    }
    lastAttemptedRefreshKey = key;
    refreshInFlight = true;
    pendingRefreshObservation = undefined;
    void Promise.resolve()
      .then(() => (destroyed ? undefined : refreshLifecycle.refresh()))
      .then(
        () => {
          settleRefresh(false);
        },
        (error: unknown) => {
          settleRefresh(true, error);
        },
      );
  };

  const armRefreshTimer = (
    observation: RefreshObservation,
    now: number,
  ): void => {
    const [deadline, explicitRetry, generation] = observation;
    if (
      destroyed ||
      browserWindow === null ||
      deadline === undefined ||
      !ownsRefreshObservation(observation)
    ) {
      return;
    }
    const delay = Math.min(
      Math.max(deadline - now, 0),
      MAX_BROWSER_TIMER_DELAY_MS,
    );
    refreshTimerGeneration = generation;
    refreshTimer = browserWindow.setTimeout(() => {
      if (destroyed || refreshTimerGeneration !== generation) {
        return;
      }
      refreshTimer = undefined;
      refreshTimerGeneration = undefined;
      observeRefresh(explicitRetry, observation);
    }, delay);
  };

  function processRefreshObservation(
    observation: RefreshObservation,
    deferDue: boolean,
    refreshClock: boolean,
  ): void {
    const [deadline, explicitRetry, , key, observedAt] = observation;
    if (destroyed || !ownsRefreshObservation(observation)) {
      return;
    }
    if (
      deadline === undefined ||
      key === undefined ||
      observedAt === undefined
    ) {
      clearRefreshTimer();
      return;
    }
    const now = refreshClock ? currentRefreshTime() : observedAt;
    if (!ownsRefreshObservation(observation)) return;
    clearRefreshTimer();
    // The clock failed, which currentRefreshTime reported.
    if (now === undefined) {
      startRefresh(observation);
      return;
    }
    if (now < deadline) {
      if (key === lastAttemptedRefreshKey) {
        lastAttemptedRefreshKey = undefined;
      }
      armRefreshTimer(observation, now);
      return;
    }
    if (!explicitRetry && key === lastAttemptedRefreshKey) {
      return;
    }
    if (deferDue) {
      armRefreshTimer(observation, now);
      return;
    }
    startRefresh(observation);
  }

  const scheduleRefresh = (): void => {
    const capture = captureRefreshObservation(false);
    if (typeof capture !== "object") return;
    const observation = capture;
    if (refreshInFlight) {
      retainRefreshObservation(observation);
      return;
    }
    processRefreshObservation(observation, true, false);
  };
  const observeRefresh = (
    explicitRetry: boolean,
    failedCaptureFallback?: RefreshObservation,
  ): void => {
    const capture = captureRefreshObservation(explicitRetry);
    if (typeof capture !== "object") {
      if (!capture) return;
      const fallback = failedCaptureFallback ?? latestRefreshObservation;
      if (
        destroyed ||
        fallback === undefined ||
        !ownsRefreshObservation(fallback) ||
        (!explicitRetry && failedCaptureFallback === undefined)
      ) {
        return;
      }
      const failClosedObservation: RefreshObservation = [
        fallback[0],
        true,
        fallback[2],
        fallback[3],
        fallback[4],
      ];
      if (refreshInFlight) {
        retainRefreshObservation(failClosedObservation);
        return;
      }
      clearRefreshTimer();
      startRefresh(failClosedObservation);
      return;
    }
    const observation = capture;
    if (refreshInFlight) {
      retainRefreshObservation(observation);
      return;
    }
    processRefreshObservation(observation, false, false);
  };
  const onPageShow = (event: PageTransitionEvent): void => {
    observeRefresh(true);
    // Only a page restored from the back-forward cache can hold a stale
    // stored decision; a first load has just read it.
    if (event.persisted) checkStoredDecision();
  };
  const onVisibilityChange = (): void => {
    if (document.visibilityState !== "visible") return;
    observeRefresh(true);
    checkStoredDecision();
  };
  // The mount hears a decision another open tab of this origin makes. A tab
  // restored from the back-forward cache, one on another subdomain sharing the
  // cookie, or one without BroadcastChannel sees it only in storage. When the
  // stored decision no longer matches what this tab last read, the tab adopts
  // it in place. It reloads at once when adoption is missing, rejects, or
  // cannot take the record. A later comparison skips that reload
  // only while storage still holds the same value, so a new withdrawal can
  // reload again. A decision that blocks a script this page ran still reloads
  // from the mount. The storage event never reaches the tab that
  // wrote. A tab that merely loads restages its stored grant in a burst of
  // writes that ends unchanged, so the storage, visibility, and bfcache
  // comparisons wait for storage to settle. A comparison that overlaps this
  // tab's own change is dropped.
  const { readStoredDecision } = options;
  const reload = options.reload ?? (() => browserWindow?.location.reload());
  // The stored value that already asked for a reload. A repeat of that value
  // does nothing; a different one, such as a later withdrawal, compares again.
  // False until the first reload, so a missing read is not itself a repeat.
  let reloadedFor: string | false | null | undefined = false;
  const requestReload = (stored: string | null | undefined): void => {
    if (destroyed || reloadedFor === stored) return;
    reloadedFor = stored;
    reload();
  };
  const readDecision = async (): Promise<string | null | undefined> => {
    try {
      return await readStoredDecision?.();
    } catch {
      return undefined;
    }
  };
  let knownDecision: Promise<string | null | undefined> | undefined;
  let { lastPersistenceStatus: knownStatus, record: knownRecord } =
    client.getSnapshot();
  let unsubscribeDecision: (() => void) | undefined;
  let decisionTimer: number | undefined;
  // Whether this tab chose since the client last judged the stored value.
  let chosen = false;
  const compareStoredDecision = async (): Promise<void> => {
    const baseline = knownDecision;
    if (!baseline) return;
    const [known, stored] = await Promise.all([baseline, readDecision()]);
    // A stored value the tab already knows can still leave an adopted grant
    // pending, when another tab's commit ended at that value. Refreshing
    // settles it and leaves a grant whose broadcast is in flight alone.
    if (destroyed || baseline !== knownDecision) return;
    // The value read after a choice made here can already be one another tab
    // wrote back over it, so the client judges it once as well. Only a value
    // that is new to this tab can reload the page. A store emptied just before
    // this tab read back its own choice is new too, while the page permits
    // something: after an objection, a reload would bring back a region's
    // default. One that cannot be read is no news to a tab that knew it empty
    // and permits nothing. A region's default ends there: the reload blocks it
    // while the store stays unreadable, which may hide another tab's objection.
    const runs = permittedNow()[0];
    const news =
      stored === known
        ? runs && chosen && stored === null
        : runs || known || stored !== undefined;
    if (!news) {
      // A choice another tab is still saving is looked at again, because a
      // cookie shared with another subdomain sends no event once it is stored.
      if (stored?.includes("pendingGrant")) checkStoredDecision();
      if (client.getSnapshot().pendingGrant) {
        void client.refresh().catch(reportError);
        return;
      }
      if (!chosen) return;
    }
    // A comparison that started earlier can reload while this read is in flight.
    if (reloadedFor === stored) return;
    try {
      // A client that cannot adopt answers as one that is busy.
      const result = await client.adoptStoredDecision?.();
      // A comparison that finished first remembers this stored value.
      if (reloadedFor === stored) return;
      // The public destroy callback can change this state while adoption awaits.
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
      if (destroyed) return;
      if (result === undefined || result === "unavailable") {
        // This tab's own refusal is still being saved or sent: look again.
        if (knownStatus === "pending" && !client.getSnapshot().pendingGrant) {
          checkStoredDecision();
        } else if (news && baseline === knownDecision) {
          // This tab's own change can start while the adoption reads.
          requestReload(stored);
        }
        return;
      }
      chosen = false;
      knownDecision = Promise.resolve(stored);
      // The adoption does not wait for its ports, and a failed cleanup there
      // is kept for the site's next refresh. What the decision revoked may
      // still run here, so the runtime enforces the current snapshot itself.
      // The reconciler runs one pass at a time and repeats a pass safely.
      // When that fails too, the tab ends as a rejected adoption did.
      if (result !== "unchanged") {
        void reconcileWhenSettled(true).catch((error: unknown) => {
          if (sharedFailure?.error !== error) reportError(error);
          requestReload(stored);
        });
      } else {
        // The client can have put its own decision back over an older copy.
        // Comparing once more remembers that one, so the same older copy counts
        // as news again. A store that holds what is known by now ends here.
        void compareStoredDecision();
      }
    } catch {
      if (news) requestReload(stored);
    }
  };
  const checkStoredDecision = (): void => {
    // Nothing is known while the stored decision is not watched.
    if (browserWindow === null || knownDecision === undefined) return;
    browserWindow.clearTimeout(decisionTimer);
    decisionTimer = browserWindow.setTimeout(() => {
      void compareStoredDecision();
    }, 500);
  };
  const startDecisionWatch = (): void => {
    if (readStoredDecision === undefined || browserWindow === null) return;
    knownDecision = readDecision();
    // A denial publishes its record before the write lands, so the baseline
    // is read again once persistence settles, not only when the record moves.
    unsubscribeDecision = client.subscribe(() => {
      const { lastPersistenceStatus, record } = client.getSnapshot();
      if (record === knownRecord && lastPersistenceStatus === knownStatus) {
        return;
      }
      knownRecord = record;
      knownStatus = lastPersistenceStatus;
      chosen = true;
      knownDecision = readDecision();
    });
    browserWindow.addEventListener("storage", checkStoredDecision);
  };
  const startRefreshLifecycle = (): void => {
    if (browserWindow === null) return;
    browserWindow.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onVisibilityChange);
    const onChange = (): void => {
      scheduleRefresh();
      // What a choice turns off stops now, also while it is still being saved.
      // An expiry is no such choice: the client enforces it, and reports it.
      const { runtime } = client.getSnapshot();
      if (
        runtime.policyReconciliation?.status !== "expired" &&
        permitted.some((id) => !runtime.permittedPurposeIds.includes(id))
      ) {
        scheduleReconciliation();
      }
    };
    unsubscribeRefresh = client.subscribe(onChange);
    // A choice made while the page was starting counts as well.
    onChange();
    startDecisionWatch();
  };
  const stopRefreshLifecycle = (): void => {
    clearRefreshTimer();
    unsubscribeRefresh?.();
    unsubscribeDecision?.();
    if (browserWindow === null) return;
    browserWindow.clearTimeout(decisionTimer);
    browserWindow.removeEventListener("pageshow", onPageShow);
    browserWindow.removeEventListener("storage", checkStoredDecision);
    document.removeEventListener("visibilitychange", onVisibilityChange);
  };
  let precedingResourceCleanup: Promise<void> | undefined;
  const waitForPrecedingResourceCleanup = (): Promise<void> => {
    precedingResourceCleanup ??= Promise.resolve().then(() =>
      options.beforeResourceReconciliation?.(),
    );
    return precedingResourceCleanup;
  };
  let destroyTask: Promise<void> | undefined;
  const destroyAndWait = (): Promise<void> => {
    if (destroyTask !== undefined) return destroyTask;
    destroyed = true;
    observer?.disconnect();
    stopRefreshLifecycle();
    resourceLifecycle.abort();
    const immediateCleanup = cleanupResources();
    if (mounted !== undefined) mounted.destroy();
    destroyTask = (async () => {
      const [precedingCleanup, initialCleanup] = await Promise.allSettled([
        waitForPrecedingResourceCleanup(),
        immediateCleanup,
      ]);
      while (activeOperations.size > 0) {
        await Promise.allSettled([...activeOperations]);
      }
      // Another tab may have stored a decision this runtime has not heard of:
      // the watch is stopped, so read it once more. A decision that differs
      // from the one this runtime last knew, or one that cannot be read, keeps
      // nothing in the final pass.
      if (knownDecision !== undefined && readStoredDecision !== undefined) {
        try {
          const [known, stored] = await Promise.all([
            knownDecision,
            readStoredDecision(),
          ]);
          if (stored !== known) decisionStale = true;
        } catch {
          decisionStale = true;
        }
      }
      const [finalCleanup] = await Promise.allSettled([cleanupResources()]);
      if (finalCleanup.status === "rejected") throw finalCleanup.reason;
      if (initialCleanup.status === "rejected") throw initialCleanup.reason;
      if (precedingCleanup.status === "rejected") {
        throw precedingCleanup.reason;
      }
    })();
    return destroyTask;
  };
  // A grant still in its broadcast phase permits nothing yet, so enforcing the
  // snapshot now would block its resources, and the reconciler's first pass
  // over a blocked resource deletes the storage the grant is about to permit.
  // Enforcement waits until no snapshot holds that grant, then enforces the
  // snapshot of that moment once. It is deferred, never skipped, so a grant
  // that settles to a refusal is still enforced here. A destroy cancels it.
  let unsubscribeDeferred: (() => void) | undefined;
  const awaitingBroadcast = (): boolean => {
    try {
      return client.getSnapshot().pendingGrant?.phase === "broadcast";
    } catch {
      return false;
    }
  };
  // The page start and the scheduled pass do not wait for the deferred pass.
  // An adoption does (`wait`), so a failure there reloads the tab as a failed
  // adoption did. The deferred pass is shared and reports its failure once.
  let deferred: Promise<void> | undefined;
  let sharedFailure: { readonly error: unknown } | undefined;
  const reconcileWhenSettled = (wait = false): Promise<void> => {
    if (!awaitingBroadcast()) {
      permitted = permittedNow();
      return reconcileCurrent();
    }
    if (unsubscribeDeferred === undefined) {
      let finish: (pass?: Promise<void>) => void = () => undefined;
      deferred = new Promise<void>((resolve) => {
        finish = (pass) => {
          unsubscribeDeferred?.();
          unsubscribeDeferred = undefined;
          resolve(pass);
        };
      });
      deferred.catch((error: unknown) => {
        sharedFailure = { error };
        reportError(error);
      });
      unsubscribeDeferred = client.subscribe(() => {
        if (destroyed) finish();
        else if (!awaitingBroadcast()) finish(reconcileWhenSettled());
      });
      resourceLifecycle.signal.addEventListener("abort", () => {
        finish();
      });
    }
    return wait && deferred ? deferred : Promise.resolve();
  };
  const scheduleReconciliation = (): void => {
    if (destroyed || reconciliationQueued) return;
    reconciliationQueued = true;
    queueMicrotask(() => {
      reconciliationQueued = false;
      if (!destroyed) void reconcileWhenSettled().catch(reportError);
    });
  };
  const startObservation = (): void => {
    startRefreshLifecycle();
    // Refresh setup can synchronously report an error that destroys the runtime.
    if (destroyed) return;
    const MutationObserverConstructor = document.defaultView?.MutationObserver;
    if (
      MutationObserverConstructor === undefined ||
      (knownResourceIds.size === 0 &&
        validateDeclarativeResources === undefined)
    ) {
      return;
    }
    observer = new MutationObserverConstructor((mutations) => {
      if (
        mutations.some((mutation) =>
          [...mutation.addedNodes, ...mutation.removedNodes].some((node) =>
            containsObservedResource(
              node,
              knownResourceIds,
              validateDeclarativeResources !== undefined,
            ),
          ),
        )
      ) {
        scheduleReconciliation();
      }
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  };
  const ready = (async () => {
    try {
      // A runtime destroyed while presentation waits never mounts; the
      // destroyed check below then cleans up.
      await (mounted?.ready ??
        presentationTurn?.then(() => (destroyed ? undefined : mount().ready)));
      await waitForPrecedingResourceCleanup();
      // The public destroy callback can change this state while initialization awaits.
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
      if (destroyed) {
        await cleanupResources();
        return;
      }
      await reconcileWhenSettled();
      // The public destroy callback can change this state while reconciliation awaits.
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
      if (destroyed) {
        await cleanupResources();
        return;
      }
    } catch (error) {
      // A failed asynchronous startup can race with the public destroy callback.
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
      if (!destroyed) {
        try {
          startObservation();
        } catch (observationError) {
          reportError(observationError);
        }
      }
      throw error;
    }
    startObservation();
  })();

  // Registered once the runtime is built, so one that fails while it is built
  // leaves nothing on the page. No press can reach the page in between.
  for (const type of VANILLA_INTERACTIONS) {
    document.defaultView?.addEventListener(
      type,
      () => {
        interacted = true;
      },
      { capture: true, passive: true, signal: resourceLifecycle.signal },
    );
  }

  return Object.freeze({
    client,
    destroy(): void {
      void destroyAndWait().catch(reportError);
    },
    destroyAndWait,
    ready,
  });
}
