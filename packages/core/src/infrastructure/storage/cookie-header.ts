/** A cookie name: one HTTP token. */
export const COOKIE_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * Every value a Cookie header holds under exactly `key`, in header order. The
 * browser store and the server reader find the decision by this one rule.
 *
 * A cookie loses only the SP and HTAB at its two ends, as RFC 6265, section
 * 5.2, trims it. The browser keeps every other character as part of the name,
 * so a name padded with U+00A0 or any other whitespace is another cookie, one
 * any sibling host can set. The key is a token, without SP, HTAB or `=`, so a
 * name that holds one is never the key. Leaving them out of the name keeps
 * the pattern linear on a long run of spaces, where `/[ \t]+$/` is quadratic.
 */
export function candidates(cookieHeader: string, key: string): string[] {
  const values: string[] = [];
  for (const segment of cookieHeader.split(";")) {
    const [, name, value] =
      /^[ \t]*([^= \t]*)=(.*[^ \t]|)/s.exec(segment) ?? [];
    if (name === key) values.push(value as string);
  }
  return values;
}
