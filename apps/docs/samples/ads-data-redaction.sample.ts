import { Window } from "happy-dom";

// docs:consumer-path: src/ads-data-redaction.ts
// docs:display:start
import type { PolicyDefinition } from "@opencookie-dev/core";
import { bootstrapOpenCookieFromHead } from "@opencookie-dev/vanilla";

declare const gtag: (...call: unknown[]) => void;
declare const policyDefinition: PolicyDefinition;

// Run from <head>, before the tag manager's own snippet. Right after the
// denied default, gtag("set", "ads_data_redaction", true) asks Google's ads
// tags to redact ad click identifiers while ad_storage stays denied.
export function startConsent(document: Document) {
  return bootstrapOpenCookieFromHead({
    document,
    googleConsentMode: {
      adsDataRedaction: true,
      command: gtag,
      mode: "basic",
      purposeMapping: {
        adPersonalizationPurposeIds: ["advertising"],
        adStoragePurposeIds: ["advertising"],
        adUserDataPurposeIds: ["advertising"],
        analyticsStoragePurposeIds: ["analytics"],
      },
    },
    policyDefinition,
  });
}
// docs:display:end

const purpose = (id: string) => ({
  dataCategoryIds: ["usage-event"] as [string],
  disclosure: `Uses ${id}.`,
  id,
  operationIds: ["measure"] as [string],
  providerIds: ["site-operator"] as [string],
  recipientIds: ["site-operator"] as [string],
  retentionIds: ["thirteen-months"] as [string],
});

export async function run(): Promise<void> {
  const calls: unknown[][] = [];
  Object.assign(globalThis, {
    gtag: (...call: unknown[]) => calls.push(call),
    policyDefinition: {
      categories: [
        { id: "optional", purposeIds: ["advertising", "analytics"] },
      ],
      dataCategories: [{ id: "usage-event" }],
      operations: [{ id: "measure" }],
      presentationRootCategoryIds: ["optional"],
      providers: [{ id: "site-operator" }],
      purposes: [purpose("advertising"), purpose("analytics")],
      recipients: [{ id: "site-operator" }],
      retentions: [{ id: "thirteen-months" }],
    } satisfies PolicyDefinition,
  });
  const window = new Window({ url: "https://shop.example.test/" });
  try {
    const starting = startConsent(window.document as unknown as Document);
    const [first, second] = calls;
    if (
      calls.length !== 2 ||
      first?.[0] !== "consent" ||
      first[1] !== "default" ||
      (first[2] as Record<string, string>)["ad_storage"] !== "denied" ||
      second?.length !== 3 ||
      second[0] !== "set" ||
      second[1] !== "ads_data_redaction" ||
      second[2] !== true
    ) {
      throw new Error("The setting must follow the denied default at once.");
    }
    const started = await starting;
    await started.ready;
    await started.client.acceptAll();
    const update = calls.at(-1);
    if (
      update?.[0] !== "consent" ||
      update[1] !== "update" ||
      (update[2] as Record<string, string>)["ad_storage"] !== "granted" ||
      calls.filter(([command]) => command === "set").length !== 1
    ) {
      throw new Error("Only Consent Mode updates may follow the setting.");
    }
    started.destroy();
  } finally {
    window.close();
    Reflect.deleteProperty(globalThis, "gtag");
    Reflect.deleteProperty(globalThis, "policyDefinition");
  }
}
