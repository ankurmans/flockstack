// The width of a line of text in a TrueType font, in ems: what the share images (next/og) can't measure for themselves. Reads the
// font's own cmap (format 4) and hmtx tables; no kerning. A character the font lacks counts as a wide one.
const MISSING = 0.7;

function readTables(view) {
	const tables = {};
	for (let index = 0; index < view.getUint16(4); index += 1) {
		const at = 12 + index * 16;
		const tag = String.fromCharCode(...[0, 1, 2, 3].map((offset) => view.getUint8(at + offset)));
		tables[tag] = view.getUint32(at + 8);
	}
	return tables;
}

function findUnicodeMap(view, cmap) {
	for (let index = 0; index < view.getUint16(cmap + 2); index += 1) {
		const at = cmap + view.getUint32(cmap + 4 + index * 8 + 4);
		if (view.getUint16(at) === 4) return at;
	}
	return null;
}

function glyphOf(view, map, code) {
	const segments = view.getUint16(map + 6) / 2;
	const [ends, starts, deltas, offsets] = [map + 14, map + 16 + segments * 2, map + 16 + segments * 4, map + 16 + segments * 6];
	for (let index = 0; index < segments; index += 1) {
		if (code > view.getUint16(ends + index * 2)) continue;
		const start = view.getUint16(starts + index * 2);
		if (code < start) return 0;
		const delta = view.getUint16(deltas + index * 2);
		const offset = view.getUint16(offsets + index * 2);
		if (!offset) return (code + delta) & 0xffff;
		const glyph = view.getUint16(offsets + index * 2 + offset + (code - start) * 2);
		return glyph ? (glyph + delta) & 0xffff : 0;
	}
	return 0;
}

// font: the file's bytes. Answers a function of a text, so one line after another reads the tables once.
export function createTextMeasure(font) {
	const view = new DataView(font.buffer, font.byteOffset, font.byteLength);
	const { head, hhea, hmtx, cmap } = readTables(view);
	const unitsPerEm = view.getUint16(head + 18);
	const metrics = view.getUint16(hhea + 34);
	const map = findUnicodeMap(view, cmap);
	return (text) =>
		[...String(text)].reduce((width, character) => {
			const glyph = map === null ? 0 : glyphOf(view, map, character.codePointAt(0));
			return width + (glyph ? view.getUint16(hmtx + Math.min(glyph, metrics - 1) * 4) / unitsPerEm : MISSING);
		}, 0);
}
