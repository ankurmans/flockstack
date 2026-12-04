// Small text rules shared by extract and check: numbers as a comparable form, quotes and word counts.
const NUMBER = /\d[\d,.]*\d|\d/g;

// "1,234.50" -> "1234.5", "07" -> "7": the same figure written two ways compares equal.
export function normalizeNumber(token) {
	const plain = String(token).replace(/,(?=\d{3}(?:\D|$))/g, "").replace(/[.,]+$/, "");
	if (!/^\d+(?:\.\d+)?$/.test(plain)) return plain;
	return String(Number(plain));
}

export function numbersIn(text) {
	return [...String(text ?? "").matchAll(NUMBER)].map(([token]) => normalizeNumber(token));
}

const QUARTER_WORDS = ["first", "second", "third", "fourth"];

// Every figure a page backs: its numbers, and "q2" for a quarter it names in words, which an issue may write "Q2".
export function pageFigures(text) {
	const quarters = [...String(text ?? "").matchAll(/\b(first|second|third|fourth)[\s-]+quarter\b/gi)].map(([, word]) => `q${QUARTER_WORDS.indexOf(word.toLowerCase()) + 1}`);
	return [...new Set([...quarters, ...numbersIn(text)])];
}

// The numbers of an issue's text that a page's figures don't have. "Q2" (or "2Q") is also had by a page that says "second
// quarter"; the year beside it is looked for like any number.
export function figuresMissing(text, figures) {
	const rest = String(text ?? "").replace(/\b(?:Q([1-4])(?!\d)|([1-4])Q(?![a-z]))/g, (label, after, before) => (figures.has(`q${after ?? before}`) ? " " : label));
	return numbersIn(rest).filter((number) => !figures.has(number));
}

export function wordCount(text) {
	return String(text ?? "").trim().split(/\s+/).filter(Boolean).length;
}

// The quoted passages of a text, straight or curly quotes.
export function quotesIn(text) {
	return [...String(text ?? "").matchAll(/[“"]([^”"\n]{2,}?)[”"]/g)].map((match) => match[1].trim());
}

// Text compared loosely: curly quotes straightened, spacing collapsed, case ignored.
export function looseText(text) {
	return String(text ?? "")
		.replace(/[“”]/g, '"')
		.replace(/[‘’]/g, "'")
		.replace(/\s+/g, " ")
		.trim()
		.toLowerCase();
}
