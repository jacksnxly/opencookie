// Characters without a shape of their own, and spaces a page would drop.
const UNSEEN =
  /[\p{C}\p{DI}\p{Zl}\p{Zp}\u2800]|(?! )\p{Zs}|(?<=^") | (?="$)| {2,}/gu;

function codeUnits(text: string): string {
  return Array.from(
    { length: text.length },
    (_, index) => `\\u${text.charCodeAt(index).toString(16).padStart(4, "0")}`,
  ).join("");
}

/**
 * A finding's name as an operator can read it.
 *
 * A storage key may hold any character. One that cannot be seen, such as a
 * line break or a second space, would make two names look the same, and a
 * control character could act on a terminal. Such a name is shown as a JSON
 * string with those characters spelled out; any other name is shown as it is.
 * A name that starts with a quotation mark is quoted too, so no two names are
 * shown as the same text.
 */
export function shownName(name: string): string {
  const quoted = JSON.stringify(name);
  const shown = quoted.replace(UNSEEN, codeUnits);
  // JSON has already spelled out a control character or half a character.
  return shown === quoted && !/^"|[\p{Cc}\p{Cs}]/u.test(name) ? name : shown;
}
