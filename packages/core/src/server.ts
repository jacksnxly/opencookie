/** Reads the stored consent decision from a request on a server. @packageDocumentation */

export {
  createConsentCookieReader,
  type ConsentCookieReader,
  type ConsentCookieReaderOptions,
  type ConsentCookieReadOptions,
  type ConsentCookieReadResult,
  type InstalledOpenCookiePolicy,
} from "./infrastructure/storage/consent-cookie-reader.js";
export type { ProcessingRestrictionSet } from "./domain/privacy-preference-resolution/index.js";
