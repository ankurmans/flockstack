// A briefing remembers what it has published, with nothing for the owner to mark. Link de-duplication can't see the same story told by
// another outlet or another broker's report on the same event, so triage's novelty score (against the published headlines) and the
// headline itself decide. Thresholds from a week of real issues: the same story elsewhere scored 0.01 to 0.33.
export const REPEAT_NOVELTY = 0.35;
// The lead takes a story that moved things on, not a small update to something already run.
export const LEAD_NOVELTY = 0.5;
export const MEMORY_TITLES = 150;

const headline = (title) =>
	String(title ?? "")
		.replace(/^\s*\d+\.\s+/, "")
		.replace(/\s+[-|]\s+[^-|]{2,40}$/, "")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();

// published: [{ title, lead }] newest first. Leads come first, so they are what a short list keeps.
export function memoryOf(published, kept = []) {
	const ordered = [...published.filter(({ lead }) => lead), ...published.filter(({ lead }) => !lead), ...kept];
	const seen = new Map();
	for (const { title } of ordered) {
		const key = headline(title);
		if (key && !seen.has(key)) seen.set(key, { title });
	}
	return [...seen.values()].slice(0, MEMORY_TITLES);
}

// Stories not already told, with one that is new enough to lead at the front.
export function dropRepeats(stories, { recent = [], minScore }) {
	if (!recent.length) return { stories, repeated: [] };
	const told = new Set(recent.map(({ title }) => headline(title)));
	const repeated = stories.filter((story) => told.has(headline(story.title)) || (story.features?.novelty ?? 1) < REPEAT_NOVELTY);
	const fresh = stories.filter((story) => !repeated.includes(story));
	const lead = fresh.find((story) => story.score >= minScore && (story.features?.novelty ?? 1) >= LEAD_NOVELTY);
	return { stories: lead ? [lead, ...fresh.filter((story) => story !== lead)] : fresh, repeated };
}
