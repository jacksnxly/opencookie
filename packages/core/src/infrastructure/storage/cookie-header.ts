/** A cookie name: one HTTP token. */
export const COOKIE_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * Every value a Cookie header holds under exactly `key`, in header order. The
 * browser store and the server reader find the decision by this one rule.
 */
export function candidates(cookieHeader: string, key: string): string[] {
  const values: string[] = [];
  for (const segment of cookieHeader.split(";")) {
    const candidate = segment.trim();
    const separator = candidate.indexOf("=");
    if (separator < 0 || candidate.slice(0, separator) !== key) continue;
    values.push(candidate.slice(separator + 1));
  }
  return values;
}
