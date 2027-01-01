// A briefing remembers what it has published, with nothing for the owner to mark. Link de-duplication can't see the same story told by
// another outlet or another broker's report on the same event, so triage's novelty score (against the published headlines) and the
// headline itself decide. Thresholds from a week of real issues: the same story elsewhere scored 0.01 to 0.33.
export const REPEAT_NOVELTY = 0.35;
// The lead takes a story that moved things on, not a small update to something already run.
export const LEAD_NOVELTY = 0.5;
export const MEMORY_TITLES = 200;
const DAY = 24 * 60 * 60_000;
// A published headline stays out this long.
export const HEADLINE_DAYS = 30;
// Leads, research figures and rating actions get reworded by other outlets for weeks, so novelty is scored against them longer.
const LASTING_DAYS = 14;
const RECENT_DAYS = 7;
const LASTING_SECTIONS = new Set(["by-the-numbers", "ratings-distress"]);

const headline = (title) =>
	String(title ?? "")
		.replace(/^\s*\d+\.\s+/, "")
		.replace(/\s+[-|]\s+[^-|]{2,40}$/, "")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();

// published: [{ title, lead, sectionId, at }] newest first. What lasts comes first, so it is what a short list keeps.
export function memoryOf(published, { kept = [], now }) {
	const within = (days) => published.filter(({ at }) => now - new Date(at) < days * DAY);
	const lasting = within(LASTING_DAYS).filter(({ lead, sectionId }) => lead || LASTING_SECTIONS.has(sectionId));
	const seen = new Map();
	for (const { title } of [...lasting, ...within(RECENT_DAYS), ...kept]) {
		const key = headline(title);
		if (key && !seen.has(key)) seen.set(key, { title });
	}
	return [...seen.values()].slice(0, MEMORY_TITLES);
}

// Stories not already told, with one that is new enough to lead at the front.
export function dropRepeats(stories, { recent = [], published = [], minScore }) {
	if (!recent.length && !published.length) return { stories, repeated: [] };
	const told = new Set([...recent, ...published].map(({ title }) => headline(title)));
	const repeated = stories.filter((story) => told.has(headline(story.title)) || (story.features?.novelty ?? 1) < REPEAT_NOVELTY);
	const fresh = stories.filter((story) => !repeated.includes(story));
	const lead = fresh.find((story) => story.score >= minScore && (story.features?.novelty ?? 1) >= LEAD_NOVELTY);
	return { stories: lead ? [lead, ...fresh.filter((story) => story !== lead)] : fresh, repeated };
}
