/* global document, location */

// A site that keeps the visitor's choice in a `__Host-` cookie. The store is
// secure and host-only by name; the fixture's server reads the same cookie.
import { CONSENT_RECORD_SCHEMA_VERSION } from "@opencookie-dev/core";
import { createCookieDecisionStore } from "@opencookie-dev/core/infrastructure";
import { bootstrapOpenCookie } from "@opencookie-dev/vanilla";

const installedPolicy = await (
  await fetch("/__host-prefix/installed.json", { cache: "no-store" })
).json();

// A module script has no document.currentScript; its element holds the nonce.
const { nonce } = document.querySelector('script[src="/host-prefix.js"]');

const store = createCookieDecisionStore({
  hostname: location.hostname,
  jar: {
    read: () => document.cookie,
    write: (serialized) => {
      document.cookie = serialized;
    },
  },
  key: "__Host-opencookie-consent",
  schemaVersion: CONSENT_RECORD_SCHEMA_VERSION,
  secure: true,
});

bootstrapOpenCookie({ installedPolicy, nonce, store });
