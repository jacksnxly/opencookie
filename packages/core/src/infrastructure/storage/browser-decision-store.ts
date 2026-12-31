import {
  decisionStoreClearPrecondition,
  decisionStorePreconditionFailure,
  type DecisionStore,
  type DecisionStoreConditionalClearResult,
  type DecisionStoreWriteResult,
} from "../../application/persistence/persist-grant.js";
import type {
  DecisionStoreReadResult,
  PersistedConsentState,
} from "../../application/runtime/initialize-consent.js";

interface StoreSnapshot {
  readonly raw: string | null | undefined;
  readonly result: DecisionStoreReadResult;
}

export function browserDecisionStore(
  inspect: () => StoreSnapshot,
  matchesStoredValue: (value: StoreSnapshot["raw"]) => boolean,
  write: (state: PersistedConsentState) => string,
  remove: () => void,
  medium: "cookie" | "storage",
): DecisionStore & { readonly clear: () => Promise<void> } {
  function promiseFrom<Result>(operation: () => Result): Promise<Result> {
    try {
      return Promise.resolve(operation());
    } catch (error) {
      return Promise.reject(
        error instanceof Error
          ? error
          : new Error(`Decision ${medium} operation failed.`),
      );
    }
  }

  return Object.freeze({
    clear(): Promise<void> {
      return promiseFrom(() => {
        remove();
        if (!matchesStoredValue(null))
          throw new Error(`Decision ${medium} clear was not confirmed.`);
      });
    },
    clearIfCurrent(
      expected: PersistedConsentState,
    ): Promise<DecisionStoreConditionalClearResult> {
      return promiseFrom<DecisionStoreConditionalClearResult>(() => {
        const { raw, result } = inspect();
        const failure = decisionStoreClearPrecondition(result, expected);
        if (failure) return failure;
        if (!matchesStoredValue(raw)) return "readback-mismatch";
        remove();
        return matchesStoredValue(null) ? "cleared" : "readback-mismatch";
      });
    },
    compareAndSet(
      expected: PersistedConsentState | null,
      candidate: PersistedConsentState,
    ): Promise<DecisionStoreWriteResult> {
      return promiseFrom<DecisionStoreWriteResult>(() => {
        const failure = decisionStorePreconditionFailure(
          inspect().result,
          expected,
        );
        if (failure) return { status: failure };

        const value = write(candidate);
        try {
          return {
            status: matchesStoredValue(value) ? "written" : "readback-mismatch",
          };
        } catch {
          return { status: "readback-mismatch" };
        }
      });
    },
    read(): Promise<DecisionStoreReadResult> {
      return Promise.resolve(inspect().result);
    },
  });
}
