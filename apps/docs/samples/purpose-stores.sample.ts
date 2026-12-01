import { Window } from "happy-dom";

// docs:consumer-path: src/purpose-stores.ts
// docs:display:start
import { bootstrapOpenCookie } from "@opencookie-dev/vanilla";

export function mountWithPurposeStores(document: Document) {
  return bootstrapOpenCookie({
    document,
    purposeStores: {
      analytics: ["cookie:ph_*_posthog", "local:ph_*_posthog"],
    },
  });
}
// docs:display:end

export async function run(): Promise<void> {
  const window = new Window({ url: "https://shop.example.test/" });
  const document = window.document as unknown as Document;
  const storage = window.localStorage;
  const vendorKey = "ph_phc_sample_posthog";
  storage.setItem(vendorKey, "{}");
  storage.setItem("cart", "{}");
  let atRevocation: string | null | undefined;
  document.addEventListener("opencookie:change", (event) => {
    const { revoked } = (event as CustomEvent<{ revoked: string[] }>).detail;
    if (revoked.includes("analytics")) {
      atRevocation = storage.getItem(vendorKey);
    }
  });

  const mounted = mountWithPurposeStores(document);
  await mounted.ready;
  if (storage.getItem(vendorKey) !== null || storage.getItem("cart") !== "{}") {
    throw new Error("A first visit must delete only the declared entry.");
  }

  await mounted.client.acceptAll();
  // The vendor starts once analytics is permitted and writes again.
  storage.setItem(vendorKey, "{}");
  await new Promise((resolve) => setTimeout(resolve, 0));
  if (storage.getItem(vendorKey) !== "{}") {
    throw new Error("A permitted purpose must keep what its vendor writes.");
  }

  await mounted.client.withdrawConsent();
  await new Promise((resolve) => setTimeout(resolve, 0));
  if (atRevocation !== null || storage.getItem(vendorKey) !== null) {
    throw new Error("The entry must be gone when the revocation is announced.");
  }
  mounted.destroy();
  window.close();
}
