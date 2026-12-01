/* global document, location */

// A site that starts its analytics vendor from its own code. The vendor has no
// blocked element to declare its storage, so the site names it in
// purposeStores and OpenCookie deletes it whenever analytics is not permitted.
import { bootstrapOpenCookie } from "@opencookie-dev/vanilla";

// The fixture host minus its first label: plain-cdn.opencookie.test.
const parentDomain = location.hostname.split(".").slice(1).join(".");
let vendorStarted = false;

// The stand-in vendor starts once analytics is permitted and writes a
// host-only cookie, a cookie on the parent domain and a localStorage key.
document.addEventListener("opencookie:change", (event) => {
  if (vendorStarted || !event.detail.permitted.includes("analytics")) return;
  vendorStarted = true;
  document.cookie = "oc_vendor_host=vendor; Path=/; SameSite=Lax";
  document.cookie = `oc_vendor_parent=vendor; Path=/; Domain=${parentDomain}; SameSite=Lax`;
  localStorage.setItem("oc_vendor_local", "vendor");
});

// A module script has no document.currentScript; its element holds the nonce.
const { nonce } = document.querySelector('script[src="/purpose-stores.js"]');

bootstrapOpenCookie({
  nonce,
  purposeStores: {
    analytics: ["cookie:oc_vendor_*", "local:oc_vendor_*"],
  },
});
