import { COVER_LIMITS, COVER_PAPERS, readCover } from "../cover-rules.js";
import { DATA_RULE, REASONING_TOKENS, asData } from "./prompts.js";

// The idea of an issue's illustrated cover (docs/COVERS-DESIGN.md): one call to the briefing's own writing model, on the owner's key.
// Delivery draws the picture. Anything that goes wrong leaves the issue without a cover, never without an issue.
const PAPER_NAMES = Object.keys(COVER_PAPERS);
const DAY_MS = 24 * 60 * 60_000;

// The paper is picked here, a new color each day: a model asked to choose takes the same one every time.
export function paperFor(date) {
	return PAPER_NAMES[Math.floor(new Date(date).getTime() / DAY_MS) % PAPER_NAMES.length];
}

const EXAMPLES = [
	{ story: "Chubb buys an insurer for $1.2 billion", subject: "A black and white halftone huge fish with an open mouth, facing left, about to swallow a tiny fish.", spot: "The tiny fish is saturated bright orange, full colour.", kicker: "Deals", lines: ["Chubb bites", "for $1.2 billion"] },
	{ story: "Catastrophe insurance prices drop", subject: "A black and white halftone hurricane swirl seen from above, shaped like a big round spiral.", spot: "A saturated red blank paper price tag on a string hangs from the swirl, full colour.", kicker: "Catastrophe rates", lines: ["Storm", "on sale"] },
	{ story: "Cyber insurance prices stop falling", subject: "A black and white halftone chunky 1980s desktop computer with a blank screen.", spot: "A saturated red chain and a big red padlock are wrapped around the computer, full colour.", kicker: "Cyber rates", lines: ["Cyber cuts", "hit pause"] },
	{ story: "A broker's sales grow 17%", subject: "A black and white halftone garden watering can pouring water.", spot: "A huge saturated bright pink flower grows beneath it, full colour.", kicker: "Brokers", lines: ["Something", "in the water"] },
	{ story: "Too much capital pushes reinsurance prices lower", subject: "A black and white halftone old bathtub.", spot: "The bathtub overflows with saturated bright green blank banknotes, full colour.", kicker: "Reinsurance", lines: ["Too much", "money"] },
];

export function coverPrompt({ subject, records, paper, language }) {
	const system = [
		"You are the art director of a news magazine. You think up the cover of one newsletter issue: a paper collage of one black and white cut-out photograph with one object in color, beside a short headline.",
		DATA_RULE,
		"Illustrate the first story with one concrete, slightly funny visual idea: an everyday object, an animal or a machine standing for what happened. One main subject, big and simple, that a person gets in a second. Never charts, coins, handshakes, light bulbs, chess pieces or a globe.",
		`The background is ${paper} paper, so the object in color has a strongly different color.`,
		"Never show a real or named person, a logo, a brand's product, a flag, a map, readable text or numbers. When the story is about deaths, injuries, abuse or people losing their homes, make no joke: a plain headline, and a calm object that has nothing to do with the damage, such as an empty chair or a folded blanket. Never show ruins, fire or a hurt person.",
		`The headline is ${COVER_LIMITS.lines - 1} short lines (${COVER_LIMITS.lines} only if needed), ${COVER_LIMITS.line} characters each at most, spaces included, in sentence case, in ${language || "English"}, with no full stop at the end. Write the headline and the picture as one joke: a common saying or plain words that the picture makes funny, the way a magazine cover does. Do not shorten the news into a label, and do not cut words that change who did what: a startup that raised money did not fund anyone. Read it once more on its own: someone who sees only the headline must not come away with something false. When no joke is both true and clear, say the news plainly. Any figure is copied from the story. The kicker names the topic in one or two words, ${COVER_LIMITS.kicker} characters at most.`,
		`Examples:\n${EXAMPLES.map((example) => JSON.stringify(example)).join("\n")}`,
		'Answer with JSON only: {"subject": "<the black and white part, one sentence>", "spot": "<the one object in color and where it is, one sentence>", "kicker": "<topic>", "lines": ["<line 1>", "<line 2>"]}',
	].join("\n\n");
	const stories = records.slice(0, 3).map(({ title, what }) => ({ title, what }));
	const user = [asData("issue title", subject), asData("stories", stories)].join("\n\n");
	return { system, user, maxTokens: 300 + REASONING_TOKENS };
}

// Two tries: a model's first headline is now and then a letter too long.
const TRIES = 2;
// A rate limit is usually the minute's tokens, spent by the writing just before: the next ticks ask again, this many times.
const RATE_LIMIT_WAITS = 3;

export async function coverIdea(ctx, { language } = {}) {
	const { run, work } = ctx;
	try {
		const { key, model } = await ctx.keyFor("write");
		const paper = paperFor(run.startedAt ?? ctx.now);
		const { system, user, maxTokens } = coverPrompt({ subject: work.draft.subject, records: work.records, paper, language });
		for (let tries = 1; tries <= TRIES; tries += 1) {
			const { json } = await ctx.models.text({ key, model, step: "cover", system, user, json: true, maxTokens, temperature: 0.8 });
			const cover = readCover({ ...json, paper });
			if (cover) return cover;
		}
		run.discoveryNotes.push({ provider: "cover", problem: "The cover idea didn't fit, so the issue has its plain card", scope: "error" });
	} catch (error) {
		if (error?.status === 429 && (work.coverWaits ?? 0) < RATE_LIMIT_WAITS) {
			work.coverWaits = (work.coverWaits ?? 0) + 1;
			return undefined;
		}
		run.discoveryNotes.push({ provider: "cover", problem: `No cover, so the issue has its plain card: ${ctx.describe(error)}`.slice(0, 300), scope: "error" });
	}
	return null;
}
