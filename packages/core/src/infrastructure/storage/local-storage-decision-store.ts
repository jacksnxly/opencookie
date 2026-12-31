import type { DecisionStore } from "../../application/persistence/persist-grant.js";
import type { DecisionStoreReadResult } from "../../application/runtime/initialize-consent.js";
import { browserDecisionStore } from "./browser-decision-store.js";
import {
  decodeDecisionRecordEnvelope,
  encodeDecisionRecordEnvelope,
} from "./decision-record-codec.js";

/** @public */
export interface StorageLike {
  readonly getItem: (key: string) => string | null;
  readonly removeItem: (key: string) => void;
  readonly setItem: (key: string, value: string) => void;
}

/** @public */
export interface LocalStorageDecisionStoreOptions {
  readonly key: string;
  readonly schemaVersion: number;
  readonly storage: StorageLike;
}

/** @public */
export interface LocalStorageDecisionStore extends DecisionStore {
  readonly clear: () => Promise<void>;
}

interface LocalStorageSnapshot {
  readonly raw: string | null | undefined;
  readonly result: DecisionStoreReadResult;
}

/** @public */
export function createLocalStorageDecisionStore(
  options: LocalStorageDecisionStoreOptions,
): LocalStorageDecisionStore {
  function inspect(): LocalStorageSnapshot {
    try {
      const raw = options.storage.getItem(options.key);
      return {
        raw,
        result:
          raw === null
            ? { status: "missing" }
            : decodeDecisionRecordEnvelope(raw, options.schemaVersion),
      };
    } catch {
      return {
        raw: undefined,
        result: { reason: "read-failed", status: "invalid" },
      };
    }
  }

  return browserDecisionStore(
    inspect,
    (value) => options.storage.getItem(options.key) === value,
    (candidate) => {
      const serialized = encodeDecisionRecordEnvelope(
        candidate,
        options.schemaVersion,
      );
      options.storage.setItem(options.key, serialized);
      return serialized;
    },
    () => {
      options.storage.removeItem(options.key);
    },
    "storage",
  );
}
