import type {
  AccessEnforcementController,
  EnforcementOperationResult,
} from "@opencookie-dev/core/infrastructure";

import {
  documentResolver,
  enforcementResult,
  requiredIdentifier,
} from "./runtime-guards.js";
import {
  deleteDeclaredStorage,
  type VanillaControllerKeep,
} from "./storage-cleanup.js";

const INERT_SCRIPT_TYPE = "text/plain";
// What data-oc-start takes: load, interaction or both, each once.
const START_TRIGGERS =
  /^\s*(?:load|interaction|load\s+interaction|interaction\s+load)\s*$/u;

/** The visitor's first one of these starts an `interaction` script. @internal */
export const VANILLA_INTERACTIONS = [
  "pointerdown",
  "keydown",
  "touchstart",
  "wheel",
] as const;

/**
 * Refuses a declaration whose `data-oc-start` is not `load`, `interaction` or
 * both, each once, or that sits on an iframe or its template. @internal
 */
export function assertDelayedStart(
  source: HTMLElement,
  resourceId: string,
): void {
  const value = source.dataset["ocStart"];
  if (
    value !== undefined &&
    (source.localName !== "script" || !START_TRIGGERS.test(value))
  ) {
    throw new TypeError(
      `Declarative resource ${resourceId} cannot declare data-oc-start="${value}": only a script takes it, with load, interaction or both.`,
    );
  }
}

/**
 * What the browser runtime adds to the options of each script controller it
 * creates, for a script that waits with `data-oc-start`. The public option
 * types leave it out. @internal
 */
export interface VanillaScriptStart {
  /** Whether the visitor has pressed, typed, touched or turned the wheel. */
  readonly interacted?: (() => boolean) | undefined;
  /** Removes every waiting start's listeners when the runtime ends. */
  readonly signal?: AbortSignal | undefined;
  /**
   * Asked when a waiting start's trigger fires: false keeps the script inert,
   * true lets it start now and counts it as a script this page ran.
   */
  readonly startLate?: (() => boolean) | undefined;
}

/** @public */
export interface BlockedScriptControllerOptions {
  readonly category?: string;
  readonly document?: Document;
  readonly nonce?: string;
  readonly resourceId: string;
}

/**
 * Creates an enforcement controller for one declaratively blocked script.
 * The source element remains inert. An executable clone exists only while the
 * resource is allowed, which makes repeated reconciliation deterministic.
 * A source with `data-oc-start` takes effect through the bootstraps, the CDN
 * drop-in and the browser binding: they wait, while the resource stays
 * allowed, for the window's `load` event, the visitor's first interaction, or
 * whichever comes first. A controller created directly starts such a source
 * when `start()` runs, and reports it, as it does any other source.
 *
 * @public
 */
export function createBlockedScriptController(
  options: BlockedScriptControllerOptions,
): AccessEnforcementController {
  const resourceId = requiredIdentifier(
    options.resourceId,
    "Blocked script resource identifier",
  );
  const category =
    options.category === undefined
      ? undefined
      : requiredIdentifier(options.category, "Blocked script category");
  const getDocument = documentResolver(
    options.document,
    "Blocked script operations require a browser Document. Pass document when using an isolated DOM.",
  );
  // The browser runtime adds what the cleanup keeps and how a start waits.
  const { interacted, keepStorageName, signal, startLate } =
    options as BlockedScriptControllerOptions &
      VanillaControllerKeep &
      VanillaScriptStart;
  const lifetime = signal === undefined ? {} : { signal };
  const activeBySource = new WeakMap<HTMLScriptElement, HTMLScriptElement>();
  // Sources waiting for their data-oc-start trigger, each with its cancel.
  const waiting = new Map<HTMLScriptElement, () => void>();
  const cancelWaiting = (): void => {
    for (const cancel of waiting.values()) cancel();
  };

  const sourceScripts = (): readonly HTMLScriptElement[] => {
    const scripts = Array.from(
      getDocument().querySelectorAll<HTMLScriptElement>(
        "script[data-oc-resource]",
      ),
    );
    return scripts.filter(
      (script) =>
        script.dataset["ocResource"] === resourceId &&
        (category === undefined || script.dataset["ocCategory"] === category),
    );
  };

  const activeScripts = (): readonly HTMLScriptElement[] =>
    Array.from(
      getDocument().querySelectorAll<HTMLScriptElement>(
        "script[data-oc-active-resource]",
      ),
    ).filter((script) => script.dataset["ocActiveResource"] === resourceId);

  const removeActiveScripts = (): void => {
    for (const script of activeScripts()) script.remove();
  };

  const activeScriptFor = (
    source: HTMLScriptElement,
  ): HTMLScriptElement | undefined => {
    const active = activeBySource.get(source);
    if (active?.isConnected === true) return active;
    activeBySource.delete(source);
    return undefined;
  };

  const insertExecutable = (source: HTMLScriptElement): void => {
    const executable = getDocument().createElement("script");
    for (const attribute of Array.from(source.attributes)) {
      if (
        attribute.name === "src" ||
        attribute.name === "type" ||
        attribute.name === "data-src" ||
        attribute.name.startsWith("data-oc-")
      ) {
        continue;
      }
      executable.setAttribute(attribute.name, attribute.value);
    }

    executable.dataset["ocActiveResource"] = resourceId;
    const executableType = source.dataset["ocType"];
    if (executableType !== undefined && executableType.length > 0) {
      executable.type = executableType;
    }
    if (options.nonce !== undefined) executable.nonce = options.nonce;

    const sourceUrl = source.dataset["src"];
    if (sourceUrl === undefined) {
      executable.textContent = source.textContent;
    } else {
      executable.src = sourceUrl;
    }
    source.parentNode?.insertBefore(executable, source.nextSibling);
    activeBySource.set(source, executable);
  };

  // The first trigger removes the others and starts the source, unless the
  // runtime no longer allows it. A stop, block, cleanup or the runtime's end
  // cancels the wait first, so a withdrawn start never happens.
  const wait = (view: Window, source: HTMLScriptElement, value: string) => {
    const triggers: [string, AddEventListenerOptions][] = [];
    if (value.includes("load")) triggers.push(["load", lifetime]);
    if (value.includes("interaction")) {
      for (const type of VANILLA_INTERACTIONS) {
        triggers.push([type, { ...lifetime, capture: true, passive: true }]);
      }
    }
    const cancel = (): void => {
      waiting.delete(source);
      for (const [type, listenerOptions] of triggers) {
        view.removeEventListener(type, fire, listenerOptions);
      }
    };
    const fire = (): void => {
      cancel();
      if (source.isConnected && (startLate?.() ?? true)) {
        insertExecutable(source);
      }
    };
    waiting.set(source, cancel);
    for (const [type, listenerOptions] of triggers) {
      view.addEventListener(type, fire, listenerOptions);
    }
  };

  return Object.freeze({
    block(): Promise<EnforcementOperationResult> {
      cancelWaiting();
      let previousExecutionUnknown = false;
      for (const script of sourceScripts()) {
        if (script.type !== INERT_SCRIPT_TYPE) {
          previousExecutionUnknown = true;
          script.type = INERT_SCRIPT_TYPE;
        }
      }
      return Promise.resolve(
        previousExecutionUnknown
          ? enforcementResult("previous-script-execution-unknown")
          : enforcementResult(),
      );
    },

    cleanup(): Promise<EnforcementOperationResult> {
      return new Promise((resolve) => {
        cancelWaiting();
        removeActiveScripts();
        deleteDeclaredStorage(
          getDocument(),
          sourceScripts(),
          resourceId,
          undefined,
          keepStorageName,
        );
        resolve(enforcementResult());
      });
    },

    discover() {
      const sources = sourceScripts();
      if (sources.length === 0) return Promise.resolve("dormant" as const);
      // A waiting start counts as active: its resource is allowed and its
      // start is in hand.
      const activeCount = sources.filter(
        (source) =>
          activeScriptFor(source) !== undefined || waiting.has(source),
      ).length;
      if (activeCount === sources.length) {
        return Promise.resolve("active" as const);
      }
      if (activeCount > 0) return Promise.resolve("partial" as const);
      return Promise.resolve(
        sources.every((script) => script.type === INERT_SCRIPT_TYPE)
          ? ("blocked" as const)
          : ("active" as const),
      );
    },

    start(): Promise<EnforcementOperationResult> {
      const resolvedDocument = getDocument();
      let scriptStarted = false;
      for (const source of sourceScripts()) {
        if (activeScriptFor(source) !== undefined || waiting.has(source)) {
          continue;
        }
        const value = source.dataset["ocStart"];
        if (value === undefined) {
          insertExecutable(source);
          scriptStarted = true;
          continue;
        }
        // A malformed value added after discovery never starts.
        if (!START_TRIGGERS.test(value)) continue;
        // Without the runtime's hooks nothing can recheck a late start or
        // report it, so a controller created directly starts it now.
        // A trigger that already happened starts it at once.
        if (
          startLate === undefined ||
          (value.includes("load") &&
            resolvedDocument.readyState === "complete") ||
          (value.includes("interaction") && interacted?.() === true)
        ) {
          insertExecutable(source);
          scriptStarted = true;
        } else if (resolvedDocument.defaultView !== null) {
          wait(resolvedDocument.defaultView, source, value);
        }
      }

      return Promise.resolve(
        scriptStarted
          ? enforcementResult("script-effects-may-persist")
          : enforcementResult(),
      );
    },

    stop(): Promise<void> {
      cancelWaiting();
      removeActiveScripts();
      return Promise.resolve();
    },
  });
}
