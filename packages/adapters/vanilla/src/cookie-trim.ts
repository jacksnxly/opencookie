/**
 * A cookie loses only the SP and HTAB at its two ends, as RFC 6265, section
 * 5.2, trims it, and as core's reader and store do. A name padded with U+00A0
 * or any other whitespace is another cookie, one a sibling host can set, so
 * `String.prototype.trim` must never stand in for this. @internal
 */
export function trimCookieSpace(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && (text[start] === " " || text[start] === "\t")) {
    start += 1;
  }
  while (end > start && (text[end - 1] === " " || text[end - 1] === "\t")) {
    end -= 1;
  }
  return text.slice(start, end);
}
