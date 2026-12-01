/** A cookie name: one HTTP token. */
export const COOKIE_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * Every value a Cookie header holds under exactly `key`, in header order. The
 * browser store and the server reader find the decision by this one rule.
 *
 * A cookie loses only the SP and HTAB at its two ends, as RFC 6265, section
 * 5.2, trims it. The browser keeps every other character as part of the name,
 * so a name padded with U+00A0 or any other whitespace is another cookie, one
 * any sibling host can set.
 *
 * One pattern walks the header once. A cookie starts at the header's start or
 * after a `;`. A name holds no SP, HTAB, `=` or `;`; the key is a token, which
 * holds none of them either, so a name that holds one is never the key. A
 * value runs to the next `;`, without its trailing SP and HTAB. The pattern
 * stays linear on a long run of spaces for two reasons: the leading-space
 * class and the name class share no character, so a cookie's start splits
 * one way only, and a value backtracks only over its own trailing spaces.
 */
export function candidates(cookieHeader: string, key: string): string[] {
  const values: string[] = [];
  for (const [, , name, value] of cookieHeader.matchAll(
    /(^|;)[ \t]*([^=; \t]*)=([^;]*[^; \t]|)/g,
  )) {
    if (name === key) values.push(value as string);
  }
  return values;
}
