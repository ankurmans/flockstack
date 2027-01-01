// Illustrated issue covers (docs/COVERS-DESIGN.md): the words of one, their limits, and the prompt its picture is made from. No
// imports, so the briefings Worker, the API Worker and the app share it.
export const COVER_IMAGE_MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
export const COVER_ART_SIZE = { width: 1344, height: 704 };
export const COVER_LIMITS = { kicker: 26, line: 16, lines: 3, scene: 320 };

// The paper behind the cut-outs. isDark: the name printed on it is white.
export const COVER_PAPERS = {
	"bright coral red": { isDark: false },
	"cobalt blue": { isDark: true },
	"lemon yellow": { isDark: false },
	"vivid purple": { isDark: true },
	"mint green": { isDark: false },
	"hot pink": { isDark: false },
	"deep emerald green": { isDark: true },
	"vivid bright pure orange": { isDark: false },
	"bright sky blue": { isDark: false },
	"marigold yellow": { isDark: false },
};

// The words are set in type, not read as HTML, so an entity a model writes (Who&rsquo;s) would print as its code.
const ENTITIES = { "&rsquo;": "’", "&lsquo;": "‘", "&#39;": "’", "&apos;": "’", "&ldquo;": "“", "&rdquo;": "”", "&quot;": "\"", "&amp;": "&", "&ndash;": "–", "&nbsp;": " " };
const clean = (value) =>
	String(value ?? "")
		.replace(/&(?:[a-z]+|#\d+);/gi, (entity) => ENTITIES[entity.toLowerCase()] ?? " ")
		.replace(/\s+/g, " ")
		.trim();

// A cover as a model or a stored issue gives it, trimmed to { paper, subject, spot, kicker, lines }, or null when a part is missing
// or doesn't fit: a cover is left out rather than cut mid-word.
export function readCover(value) {
	if (!value || typeof value !== "object") return null;
	const paper = clean(value.paper).toLowerCase();
	const [subject, spot, kicker] = [value.subject, value.spot, value.kicker].map(clean);
	const lines = (Array.isArray(value.lines) ? value.lines : []).map(clean).filter(Boolean);
	if (!Object.hasOwn(COVER_PAPERS, paper) || !subject || !spot || !kicker) return null;
	if (subject.length > COVER_LIMITS.scene || spot.length > COVER_LIMITS.scene || kicker.length > COVER_LIMITS.kicker) return null;
	if (lines.length < 2 || lines.length > COVER_LIMITS.lines || lines.some((line) => line.length > COVER_LIMITS.line)) return null;
	return { paper, subject, spot, kicker, lines };
}

// The picture only: the model never draws the words, which the card sets in type over the empty left side.
export function coverArtPrompt({ paper, subject, spot }) {
	return [
		`Editorial magazine paper collage. Background: one flat sheet of ${paper} construction paper with visible fibre and grain, completely plain.`,
		`${subject} The black and white parts are vintage newspaper halftone photographs with coarse ink dots, cut out with scissors, with a rough torn cream paper edge. ${spot}`,
		`Everything sits in the right 60 percent of the frame, large and bold, cropped by the right and bottom edges. The left 40 percent is only the empty flat ${paper} paper.`,
		"High contrast, witty, bold, printed ink texture. No text, no letters, no numbers, no logos, no signs, no labels.",
	].join(" ");
}

// Where a cover's picture is kept in the IMAGES bucket.
export function getCoverArtKey(newsletterId, campaignId) {
	return `covers/${newsletterId}/${campaignId}.jpg`;
}
