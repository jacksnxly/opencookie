import { describe, expect, it } from "vitest";

import { shownName } from "./shown-name.js";

describe("showing a finding's name", () => {
  it.each(["_ga", "local:cart?a", 'local:"quoted"', "session:größe 東京"])(
    "shows %s as it is",
    (name) => {
      expect(shownName(name)).toBe(name);
    },
  );

  // Two names that look the same would leave an operator guessing which one a
  // decision is for.
  it.each([
    ["a line feed", "local:a\nb", '"local:a\\nb"'],
    ["a carriage return", "local:a\rb", '"local:a\\rb"'],
    ["a terminal escape", "local:\u001b[2J", '"local:\\u001b[2J"'],
    ["a zero-width space", "local:a\u200bb", '"local:a\\u200bb"'],
    ["a line separator", "local:a\u2028b", '"local:a\\u2028b"'],
    ["a non-breaking space", "local:a\u00a0b", '"local:a\\u00a0b"'],
    [
      "a character outside the BMP",
      "local:a\u{e0001}b",
      '"local:a\\udb40\\udc01b"',
    ],
    ["half a character", "local:a\ud800b", '"local:a\\ud800b"'],
    ["an invisible joiner", "local:a\u034fb", '"local:a\\u034fb"'],
    ["a blank Hangul letter", "local:a\u3164b", '"local:a\\u3164b"'],
    ["a blank Braille cell", "local:a\u2800b", '"local:a\\u2800b"'],
    ["two spaces", "local:a  b", '"local:a\\u0020\\u0020b"'],
    ["a space at the end", "local:a ", '"local:a\\u0020"'],
  ])("spells out %s", (_label, name, shown) => {
    expect(shownName(name)).toBe(shown);
  });

  // Otherwise a name could be spelled like the shown form of another one.
  it("quotes a name that itself starts with a quotation mark", () => {
    const literal = '"local:a\\nb"';

    expect(shownName(literal)).toBe(String.raw`"\"local:a\\nb\""`);
    expect(shownName(literal)).not.toBe(shownName("local:a\nb"));
  });
});
