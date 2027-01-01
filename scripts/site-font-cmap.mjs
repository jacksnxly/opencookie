import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";

// The cinema face is a WOFF subset with a Unicode BMP cmap (format 4).
export function cinemaGlyphs(woff) {
  assert.equal(
    woff.toString("ascii", 0, 4),
    "wOFF",
    "Expected a Fraunces WOFF",
  );
  assert.ok(woff.length < 12000, "Fraunces subset exceeds 12 KB");
  let cmap;
  for (let index = 0; index < woff.readUInt16BE(12); index++) {
    const row = 44 + 20 * index;
    if (woff.toString("ascii", row, row + 4) !== "cmap") continue;
    const offset = woff.readUInt32BE(row + 4);
    const length = woff.readUInt32BE(row + 8);
    const table = woff.subarray(offset, offset + length);
    cmap = length === woff.readUInt32BE(row + 12) ? table : inflateSync(table);
    break;
  }
  assert.ok(cmap, "Missing Fraunces cmap");

  for (let index = 0; index < cmap.readUInt16BE(2); index++) {
    const record = 4 + 8 * index;
    const platform = cmap.readUInt16BE(record);
    const offset = cmap.readUInt32BE(record + 4);
    if (platform !== 0 || cmap.readUInt16BE(offset) !== 4) continue;

    const segments = cmap.readUInt16BE(offset + 6) / 2;
    const ends = offset + 14;
    const starts = ends + 2 * segments + 2;
    const deltas = starts + 2 * segments;
    const ranges = deltas + 2 * segments;
    const covered = new Set();
    for (let segment = 0; segment < 2 * segments; segment += 2) {
      const start = cmap.readUInt16BE(starts + segment);
      const end = cmap.readUInt16BE(ends + segment);
      const delta = cmap.readInt16BE(deltas + segment);
      const range = cmap.readUInt16BE(ranges + segment);
      for (let code = start; code <= end && code !== 0xffff; code++) {
        const glyph = range
          ? cmap.readUInt16BE(ranges + segment + range + (code - start) * 2)
          : code;
        if ((!range || glyph !== 0) && ((glyph + delta) & 0xffff) !== 0)
          covered.add(String.fromCharCode(code));
      }
    }
    return covered;
  }
  assert.fail("Missing Fraunces Unicode format 4 cmap");
}
