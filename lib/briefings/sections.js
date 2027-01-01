import { CODE_FORMATS, DISCOVERY_MAXIMUMS } from "../briefing-rules.js";
import { checkLinks, claimChecks, codeChecks, faultyParagraphs, headlineCheck, renderedLinks } from "./check.js";
import { extractOneLiner, extractStory } from "./extract.js";
import { writeFilingsSection } from "./form-d.js";
import { writeHiringSection } from "./hiring.js";
import { BudgetStop } from "./meter.js";
import { NO_SECTION, assignPrompt, assignTypeSafe, sectionWritePrompt } from "./prompts.js";
import { ProviderError, isAuthFailure } from "./providers.js";
import { CutOffError, citesOf, draftParagraphs, labelOrigins, languageName, linkCitations, parseDraft, sanitizeModelMarkdown, textInFull, withoutParagraphs } from "./write.js";

// A sectioned briefing (models/Briefing.js sections): the issue is a fixed, labelled skeleton of sections in reading order, each
// with its purpose, format (prose sentences or sourced one-liners), item cap, share of the extract and write budget and
// priority. After triage every shortlisted story is assigned to one section (or none); sections are filled in priority order up
// to their caps, the lead taking the best story overall; each item is extracted at the size its format needs; each section is
// written from its own records; the sections are rendered in reading order under their titles. When money runs short the
// sections are written in priority order and the rest are skipped_budget. Without sections nothing here runs.
export function isSectioned(briefing) {
	return Array.isArray(briefing?.sections) && briefing.sections.length > 0;
}

// The sections with their reading order, priority (unset: after the set ones, in reading order) and share (unset: an equal part of
// what the set shares leave).
export function sectionsOf(briefing) {
	const sections = (briefing.sections ?? []).map((section, order) => ({ ...section, order, maxItems: Math.max(1, Math.floor(section.maxItems || 1)) }));
	const set = sections.filter(({ budgetShare }) => Number.isFinite(budgetShare));
	const left = Math.max(0, 100 - set.reduce((total, { budgetShare }) => total + budgetShare, 0));
	const unset = sections.length - set.length;
	return sections.map((section) => ({ ...section, budgetShare: Number.isFinite(section.budgetShare) ? section.budgetShare : unset ? left / unset : 0 }));
}

export function byPriority(sections) {
	return [...sections].sort((a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity) || a.order - b.order);
}

// The lead: the first section by priority written as sentences. It takes the best story overall.
export function leadOf(sections) {
	return byPriority(sections).find(({ format }) => format === "sentences") ?? null;
}

// Each section's cap in USD: its share of the extract and write steps' shares of the budget.
export function sectionCaps(sections, meter) {
	const pool = meter.shareOf("extract") + meter.shareOf("write");
	return Object.fromEntries(sections.map(({ id, budgetShare }) => [id, (pool * budgetShare) / 100]));
}

// The sections filled with news. The others are written by code from data (CODE_FORMATS).
export function newsSections(sections) {
	return sections.filter(({ format }) => !CODE_FORMATS.includes(format));
}

// A shortlist wide enough to fill every section's cap, within the funnel's maximum.
export function sectionedShortlist(briefing, shortlist) {
	const caps = newsSections(sectionsOf(briefing)).reduce((total, { maxItems }) => total + maxItems, 0);
	return Math.min(DISCOVERY_MAXIMUMS.shortlist, Math.max(shortlist, Math.ceil(caps * 1.25)));
}

const SITE_NAME = /\s+\|\s+[^|]*$/;
export const NOTHING_HAPPENED = /^(?:#+ [^\n]*\n\s*)?[*_>\s]*(?:there (?:is|are|was|were) )?no\b[^.\n]{0,120}?\b(?:reported|released|announced|disclosed|published)\b/i;

// { storyId: sectionId | "none" }: one Jev request with a Choice question per story, or one JSON call to the triage model.
export async function assignStories(ctx, stories, sections) {
	const { briefing } = ctx;
	const step = await ctx.keyFor("triage");
	const valid = new Set(sections.map(({ id }) => id));
	const pick = (value) => (valid.has(value) ? value : NO_SECTION);
	if (step.key.provider === "typesafe") {
		const { state, questions } = assignTypeSafe({ briefing, stories, sections });
		const { answers } = await ctx.models.typesafe({ key: step.key, model: step.model, step: "triage", state, questions });
		return Object.fromEntries(stories.map((story) => [story.id, pick(answers?.[`${story.id}_section`]?.choice)]));
	}
	const { system, user, maxTokens } = assignPrompt({ briefing, stories, sections });
	const { json } = await ctx.models.text({ key: step.key, model: step.model, step: "triage", system, user, json: true, maxTokens, temperature: 0 });
	return Object.fromEntries(stories.map((story) => [story.id, pick(json?.sections?.[story.id])]));
}

// Sections filled in priority order up to their caps by score, one section a story. The lead takes the best story overall; the
// others take the stories assigned to them over their format's bar (minScore for sentences, three quarters of it for one-liners).
export function fillSections({ scored, assignment, sections, minScore }) {
	const used = new Set();
	const filled = Object.fromEntries(sections.map(({ id }) => [id, []]));
	const lead = leadOf(sections);
	if (lead && scored[0] && scored[0].score >= minScore) {
		filled[lead.id].push(scored[0]);
		used.add(scored[0].key);
	}
	for (const section of byPriority(sections)) {
		const bar = section.format === "sentences" ? minScore : minScore * 0.75;
		for (const story of scored) {
			if (filled[section.id].length >= section.maxItems) break;
			if (used.has(story.key) || assignment[story.id] !== section.id || story.score < bar) continue;
			filled[section.id].push(story);
			used.add(story.key);
		}
	}
	return filled;
}

// Why a section has no story, for the run page: nothing was about it, or what was scored under its bar.
export function emptyReason(section, scored, assignment, minScore) {
	const about = scored.filter((story) => assignment[story.id] === section.id);
	if (!about.length) return "No story found was about this section";
	const bar = Math.round(section.format === "sentences" ? minScore : minScore * 0.75);
	const best = Math.round(Math.max(...about.map(({ score }) => score)));
	return about.every(({ score }) => score < bar) ? `${about.length === 1 ? "1 story was" : `${about.length} stories were`} about it, the best scored ${best}, under its bar of ${bar}` : "Its stories went to sections before it";
}

// After triage's scores and the merge: assignment, then the picks. Answers the triage stage's result.
export async function pickSectioned(ctx, scored, describeStory) {
	const { run, briefing, work } = ctx;
	const sections = sectionsOf(briefing);
	let assignment = {};
	try {
		assignment = await assignStories(ctx, scored, newsSections(sections));
	} catch (error) {
		if (isAuthFailure(error) || !(error instanceof BudgetStop || error instanceof ProviderError)) throw error;
		work.partial = true;
		run.discoveryNotes.push({ provider: "sections", problem: `Stories couldn't be sorted into sections, so only the lead was filled: ${ctx.describe(error)}`, scope: error instanceof BudgetStop ? "budget" : "error" });
	}
	const filled = { ...Object.fromEntries(sections.map(({ id }) => [id, []])), ...fillSections({ scored, assignment, sections: newsSections(sections), minScore: work.minScore }) };
	const picked = [];
	for (const section of sections) {
		for (const story of filled[section.id]) picked.push({ ...story, sectionId: section.id, kind: section.format === "sentences" ? "full" : "brief" });
	}
	work.picked = picked;
	work.brief = [];
	work.sectionPlan = sections.map(({ id, title, format, maxItems, budgetShare, priority, order }) => ({ id, title, format, maxItems, budgetShare, priority, order }));
	run.sections = sections.map(({ id, title, format }) => ({ id, title, status: "empty", items: filled[id].length, costUsd: 0, ...(!filled[id].length && !CODE_FORMATS.includes(format) && { problem: emptyReason({ id, format }, scored, assignment, work.minScore) }) }));
	run.counts.picked = picked.length;
	run.stories = picked.map((story) => describeStory(story, briefing));
	return picked.length ? { next: "extract" } : { finish: "no_news" };
}

function rateLimitWait(ctx, error, key) {
	ctx.work.rateLimited ??= {};
	ctx.work.rateLimited[key] = (ctx.work.rateLimited[key] ?? 0) + 1;
	if (ctx.work.rateLimited[key] > RATE_LIMIT_ATTEMPTS) return null;
	return Number.isFinite(error.retryAfterMs) ? error.retryAfterMs : 60_000;
}

// A 429 (Groq's per-minute token limit) is waited out within the tick, or the run is saved and goes on at the next tick; only
// after RATE_LIMIT_ATTEMPTS is the item given up.
const RATE_LIMIT_ATTEMPTS = 6;

async function waitOrYield(ctx, error, key) {
	const wait = rateLimitWait(ctx, error, key);
	if (wait === null) return null;
	if (ctx.canWait(wait)) {
		await ctx.sleep(wait);
		return { partial: true };
	}
	return { yield: true };
}

function priorityOf(work) {
	return new Map(byPriority(work.sectionPlan).map(({ id }, index) => [id, index]));
}

// One item per pass, the sections in priority order. A section past its share does less; past the run's budget, every item left
// is skipped and its section marked skipped_budget when it is left with nothing.
export async function extractSectioned(ctx, helpers) {
	const { run, briefing, work } = ctx;
	work.records ??= [];
	work.dropped ??= [];
	work.done ??= [];
	work.extractFailed ??= [];
	work.skippedForBudget ??= {};
	const rank = priorityOf(work);
	const queue = [...work.picked].sort((a, b) => rank.get(a.sectionId) - rank.get(b.sectionId) || b.score - a.score);
	const story = queue.find(({ key }) => !work.done.includes(key));
	if (!story) {
		run.stories = work.picked.filter(({ key }) => work.records.some((record) => record.storyKey === key)).map((each) => helpers.describeStory(each, briefing));
		if (work.records.length) return { next: "write" };
		if (Object.keys(work.skippedForBudget).length) throw new BudgetStop("Stopped at the extract step: not one section's story fitted the budget.", { step: "extract", scope: "run" });
		return { finish: "no_news" };
	}
	if (work.extractOutOfMoney) {
		work.skippedForBudget[story.sectionId] = (work.skippedForBudget[story.sectionId] ?? 0) + 1;
		work.done.push(story.key);
		return { partial: true };
	}
	const section = work.sectionPlan.find(({ id }) => id === story.sectionId);
	const { key, model } = await ctx.keyFor("extract");
	const extract = section.format === "one-liners" ? extractOneLiner : extractStory;
	try {
		const result = await extract({ briefing, story, n: (work.nextN = (work.nextN ?? 0) + 1), since: work.since, fetcher: ctx.fetcher, providerFetch: helpers.providerFetch, key, model, models: ctx.models, resolved: (work.resolved ??= {}), sectionId: section.id });
		if (result.stale) {
			(work.stale ??= []).push(result.stale);
			work.dropped.push({ storyKey: story.key, title: story.title, problems: ["older than the previous run"], stale: true });
		} else if (result.record) {
			work.records.push({ ...result.record, sectionId: section.id });
			story.url = result.record.url;
			story.sourceKind = result.record.sourceKind;
			if (result.previewImage) story.previewImage = result.previewImage;
		} else work.dropped.push(result.dropped);
	} catch (error) {
		if (error instanceof ProviderError && error.status === 429) {
			const next = await waitOrYield(ctx, error, `extract:${story.key}`);
			if (next) return next;
		}
		if (error instanceof BudgetStop) {
			work.skippedForBudget[section.id] = (work.skippedForBudget[section.id] ?? 0) + 1;
			work.partial = true;
			if (error.scope !== "section") {
				work.extractOutOfMoney = true;
				run.discoveryNotes.push({ provider: "extract", problem: "The budget ran out during extract: the remaining sections' stories were left out", scope: "budget" });
			}
		} else if (error instanceof ProviderError && !isAuthFailure(error)) {
			work.extractFailed.push({ storyKey: story.key, title: story.title, problem: ctx.describe(error) });
		} else throw error;
	}
	work.done.push(story.key);
	return { partial: true };
}

// A section's Markdown held to its format: no headings of the issue's level, and for one-liners only cited bullets, each with its
// main entity in bold.
export function shapeSection(markdown, section, records) {
	const text = String(markdown ?? "")
		.trim()
		.replace(/^#{1,6}\s+[^\n]*\n*/, "")
		.replace(/^#{1,2}(\s)/gm, "###$1")
		.trim();
	if (section.format !== "one-liners") return text;
	const byNumber = new Map(records.map((record) => [record.n, record]));
	return text
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => /^[-*] /.test(line) && citesOf(line).some((n) => byNumber.has(n)))
		.map((line) => {
			const body = line.replace(/^[-*] /, "");
			if (/^\*\*[^*]+\*\*/.test(body)) return `- ${body}`;
			const entity = byNumber.get(citesOf(line)[0])?.entities?.[0];
			return entity ? `- **${entity}** ${body}` : `- ${body}`;
		})
		.join("\n");
}

// The issue: the written sections in reading order under their titles.
export function renderSections(plan, drafts) {
	return [...plan]
		.sort((a, b) => a.order - b.order)
		.filter(({ id }) => drafts[id]?.markdown)
		.map(({ id, title }) => `## ${title}\n\n${drafts[id].markdown}`)
		.join("\n\n");
}

function setSection(run, id, fields) {
	const entry = run.sections.find((section) => section.id === id);
	if (entry) Object.assign(entry, fields);
}

// One section per pass, in priority order. A section the budget can't pay for is skipped_budget; past the run's budget, so are
// all after it. A section with no records is empty and left out of the issue.
export async function writeSectioned(ctx, helpers) {
	const { run, briefing, work } = ctx;
	work.sectionDrafts ??= {};
	const lead = leadOf(work.sectionPlan);
	const next = byPriority(work.sectionPlan).find(({ id }) => !work.sectionDrafts[id]);
	if (CODE_FORMATS.includes(next?.format)) return writeFromData(ctx, next, helpers);
	if (next) {
		const records = work.records.filter(({ sectionId }) => sectionId === next.id);
		if (!records.length) {
			const hadStories = (run.sections.find(({ id }) => id === next.id)?.items ?? 0) > 0;
			work.sectionDrafts[next.id] = work.skippedForBudget?.[next.id] ? { status: "skipped_budget" } : { status: "empty", ...(hadStories && { problem: "Its stories were left out before writing: older than the lookback, already sent, or their pages couldn't be read" }) };
		} else if (work.writeOutOfMoney) {
			work.sectionDrafts[next.id] = { status: "skipped_budget" };
		} else {
			const isLead = next.id === lead?.id;
			const others = isLead ? work.records.filter(({ sectionId }) => sectionId !== next.id).slice(0, 3).map(({ n, title }) => ({ n, title: title?.replace(SITE_NAME, "") })) : [];
			const { system, user, maxTokens } = sectionWritePrompt({ briefing, section: next, records, next: others, lead: isLead, language: languageName(briefing.languages?.[0] ?? "en") });
			try {
				const { key, model } = await ctx.keyFor("write");
				const { text } = await textInFull(ctx.models, { key, model, step: "write", sectionId: next.id, system, user, maxTokens, temperature: 0.4 }, `The ${next.title} section`);
				const parsed = isLead ? parseDraft(text) : { markdown: sanitizeModelMarkdown(text) };
				const markdown = shapeSection(parsed.markdown, next, [...records, ...work.records.filter(({ n }) => others.some((other) => other.n === n))]);
				// A lead that only says nothing happened is no lead: the issue goes without one.
				const nothing = isLead && NOTHING_HAPPENED.test(markdown ?? "");
				work.sectionDrafts[next.id] = markdown && !nothing ? { status: "written", markdown } : { status: "empty", ...(nothing && { problem: "Its story reported no news" }) };
				if (isLead && !nothing) work.leadDraft = { subject: parsed.subject, previewText: parsed.previewText };
			} catch (error) {
				if (error instanceof ProviderError && error.status === 429) {
					const wait = await waitOrYield(ctx, error, `write:${next.id}`);
					if (wait) return wait;
				}
				if (error instanceof BudgetStop) {
					work.partial = true;
					work.sectionDrafts[next.id] = { status: "skipped_budget", problem: error.message.slice(0, 160) };
					if (error.scope !== "section") work.writeOutOfMoney = true;
				} else if (error instanceof CutOffError) {
					work.partial = true;
					work.sectionDrafts[next.id] = { status: "failed", problem: error.message.slice(0, 160) };
				} else if (error instanceof ProviderError && !isAuthFailure(error)) {
					work.partial = true;
					work.sectionDrafts[next.id] = { status: "failed", problem: ctx.describe(error).slice(0, 160) };
				} else throw error;
			}
		}
		const draft = work.sectionDrafts[next.id];
		setSection(run, next.id, { status: draft.status, items: draft.status === "written" ? records.length : 0, ...(draft.problem && { problem: draft.problem }) });
		return { partial: true };
	}
	const body = renderSections(work.sectionPlan, work.sectionDrafts);
	if (!body) {
		if (Object.values(work.sectionDrafts).some(({ status }) => status === "skipped_budget")) throw new BudgetStop("Stopped at the write step: not one section fitted the budget.", { step: "write", scope: "run" });
		throw new Error("No section could be written");
	}
	const written = new Set(Object.entries(work.sectionDrafts).filter(([, { status }]) => status === "written").map(([id]) => id));
	work.records = work.records.filter(({ sectionId }) => written.has(sectionId));
	const first = work.records[0];
	work.draft = { subject: work.leadDraft?.subject || first?.title?.replace(SITE_NAME, "").slice(0, 120) || briefing.name, previewText: work.leadDraft?.previewText ?? "", markdown: labelOrigins(body, work.records) };
	return { next: "check" };
}

// A section written from data costs no model call: code reads the source and writes its lines, whatever money is left.
const FROM_DATA = {
	hiring: {
		provider: "job-boards",
		nothing: "No company started a new hiring move",
		write: (ctx, shared, { providerFetch }) => writeHiringSection({ ...shared, boards: ctx.briefing.discovery?.jobBoards ?? [], open: (url) => providerFetch(url, { fresh: true }) }),
	},
	filings: {
		provider: "sec",
		nothing: "No new insurance raise was filed",
		write: (ctx, shared) => writeFilingsSection({ ...shared, contact: ctx.env?.SEC_CONTACT_EMAIL, sleep: ctx.sleep }),
	},
};

async function writeFromData(ctx, section, helpers) {
	const { run, work } = ctx;
	const source = FROM_DATA[section.format];
	const written = await source.write(ctx, { section, work, seen: ctx.seen, api: ctx.fetcher.api, now: ctx.now, nextN: () => (work.nextN = (work.nextN ?? 0) + 1) }, helpers);
	if (!written) return { partial: true };
	for (const problem of written.problems.slice(0, 20)) run.discoveryNotes.push({ provider: source.provider, problem, scope: "error" });
	const { records, markdown } = written;
	work.records.push(...records);
	// Its links came from the source's own lists just now, so the check doesn't open them again.
	for (const { url } of records) (work.resolved ??= {})[url] = "ok";
	work.sectionDrafts[section.id] = records.length ? { status: "written", markdown } : { status: "empty", problem: source.nothing };
	const { status, problem } = work.sectionDrafts[section.id];
	setSection(run, section.id, { status, items: records.length, ...(problem && { problem }) });
	return { partial: true };
}

// The most items an issue loses to its checks: one with more wrong than this keeps the rest, blockers and all, for its owner.
export const MAX_ITEMS_LEFT_OUT = 3;

// The paragraphs of a section to take out for what a blocker says about them, so one wrong item doesn't hold the whole issue:
// { faults, out: [{ text, why }] }, out with the "Why it matters" lines that read from a story taken out too. None past the
// issue's allowance, and none of a lead whose opening story is at fault: the subject speaks for it, so the owner has to see it.
function itemsToLeaveOut({ markdown, faults, isLead, allowance }) {
	const paragraphs = draftParagraphs(markdown);
	const faulty = paragraphs.filter(({ id }) => faults[id]);
	if (faulty.length > allowance || (isLead && faulty.includes(paragraphs.find(({ analysis }) => !analysis)))) return { faults: 0, out: [] };
	const out = new Map(faulty.map((paragraph) => [paragraph, faults[paragraph.id]]));
	for (const paragraph of faulty.filter(({ analysis }) => !analysis)) {
		for (const next of paragraphs.slice(paragraphs.indexOf(paragraph) + 1)) {
			if (!next.analysis || next.section !== paragraph.section) break;
			if (!out.has(next)) out.set(next, "reads from a story taken out");
		}
	}
	return { faults: faulty.length, out: paragraphs.filter((paragraph) => out.has(paragraph)).map((paragraph) => ({ text: paragraph.text, why: out.get(paragraph) })) };
}

// The claim check's answer for a section after paragraphs were taken out: the verdicts on those left, under their new ids. No
// claim is asked again, as each was judged on its own against its records.
function claimsLeft(claims, before, after) {
	if (!claims.length) return claims;
	const was = new Map(draftParagraphs(before).map(({ id, text }) => [`claim:${id}`, text]));
	const paragraphs = draftParagraphs(after);
	const left = claims.flatMap((check) => {
		const now = was.has(check.id) && paragraphs.find(({ text }) => text === was.get(check.id));
		return now ? [{ ...check, id: `claim:${now.id}` }] : [];
	});
	if (left.length) return left;
	const count = paragraphs.filter(({ cites, analysis }) => cites.length && !analysis).length;
	return [count ? { id: "claims", status: "pass", message: `${count === 1 ? "1 claim matches its source" : `${count} claims match their sources`}` } : { id: "claims", status: "warning", message: "No cited claim to check" }];
}

// The checks, section by section, each recorded as "<section id>/<check id>"; the links of the whole issue first, resumable. An
// item a check blocks (a figure on no page it cites, a claim its source doesn't support, an item that ends wrong) is taken out and
// its section checked again, and a warning says what went: nothing that failed stays in an issue this lets through.
export async function checkSectioned(ctx, leftOutChecks) {
	const { run, briefing, work } = ctx;
	const { draft, records } = work;
	work.linkStates ??= {};
	const resolved = work.resolved ?? {};
	const toCheck = renderedLinks(linkCitations(draft.markdown, records)).filter((url) => resolved[url] !== "ok" && !/robots\.txt/.test(resolved[url] ?? ""));
	if (!(await checkLinks({ links: toCheck, fetcher: ctx.fetcher, states: work.linkStates, hasTime: ctx.hasTime })).done) return { partial: true };
	const checks = [];
	const step = await ctx.keyFor("check");
	const sameModel = step.model === briefing.steps?.write?.model && String(briefing.steps?.check?.keyId) === String(briefing.steps?.write?.keyId);
	const lead = leadOf(work.sectionPlan);
	const drafts = { ...work.sectionDrafts };
	const gone = new Set();
	const changed = new Set();
	let allowance = MAX_ITEMS_LEFT_OUT;
	const read = (section, body) => {
		const own = records.filter(({ sectionId, n }) => sectionId === section.id && !gone.has(n));
		const cited = new Set(citesOf(body));
		const grounds = records.filter(({ n }) => cited.has(n) || own.some((record) => record.n === n));
		const markdown = `## ${section.title}\n\n${body}`;
		return { own, grounds, sectionDraft: { markdown, subject: section.id === lead?.id ? draft.subject : "", previewText: section.id === lead?.id ? draft.previewText : "" } };
	};
	const code = async ({ own, grounds, sectionDraft }) => {
		const found = await codeChecks({ draft: sectionDraft, linkedMarkdown: linkCitations(sectionDraft.markdown, grounds), records: grounds, fetcher: ctx.fetcher, resolved, linkStates: work.linkStates, headline: false });
		return found.filter(({ id }) => id !== "length" && (id !== "originals" || own.length));
	};
	for (const section of [...work.sectionPlan].sort((a, b) => a.order - b.order)) {
		if (drafts[section.id]?.status !== "written") continue;
		const body = drafts[section.id].markdown;
		let state = read(section, body);
		// A hiring line is written by code from the board's own list: there is no model's claim to check.
		let claims = sameModel || CODE_FORMATS.includes(section.format) ? [] : await claimChecks({ draft: state.sectionDraft, records: state.grounds, key: step.key, model: step.model, models: ctx.models, sectionId: section.id, batched: true });
		const faults = faultyParagraphs(state.sectionDraft.markdown, state.grounds);
		for (const { id, status, message } of claims) if (status === "blocker") faults[id.slice("claim:".length)] ??= message.startsWith("Contradicted") ? "contradicted by its source" : "not supported by its source";
		const { faults: wrong, out } = itemsToLeaveOut({ markdown: state.sectionDraft.markdown, faults, isLead: section.id === lead?.id, allowance });
		const rest = out.length ? withoutParagraphs(body, out.map(({ text }) => text)) : body;
		// The issue's last words are never taken out: it stays as written, for its owner.
		if (out.length && (rest || Object.values(drafts).filter(({ status }) => status === "written").length > 1)) {
			allowance -= wrong;
			changed.add(section.id);
			const stillCited = new Set(citesOf(rest));
			for (const n of out.flatMap(({ text }) => citesOf(text))) if (!stillCited.has(n) && records.some((record) => record.n === n && record.sectionId === section.id)) gone.add(n);
			checks.push({ id: `${section.id}/left_out_items`, status: "warning", message: `Taken out after failing a check: ${out.map(({ text, why }) => `"${text.replace(/\s+/g, " ").slice(0, 200)}" (${why})`).join("; ")}` });
			if (!rest) {
				drafts[section.id] = { status: "empty", problem: "Its items were taken out after failing a check" };
				continue;
			}
			drafts[section.id] = { ...drafts[section.id], markdown: rest };
			const before = state.sectionDraft.markdown;
			state = read(section, rest);
			claims = claimsLeft(claims, before, state.sectionDraft.markdown);
		}
		checks.push(...[...(await code(state)), ...claims].map((check) => ({ ...check, id: `${section.id}/${check.id}` })));
	}
	if (changed.size) {
		const body = renderSections(work.sectionPlan, drafts);
		const stillCited = new Set(citesOf(body));
		work.sectionDrafts = drafts;
		// A record whose item went stays only while the issue still links it, as the lead's line of next stories may.
		work.records = records.filter(({ n }) => !gone.has(n) || stillCited.has(n));
		work.draft = { ...draft, markdown: labelOrigins(body, work.records) };
		for (const id of changed) setSection(run, id, { status: drafts[id].status, items: records.filter(({ sectionId, n }) => sectionId === id && !gone.has(n)).length, ...(drafts[id].problem && { problem: drafts[id].problem }) });
	}
	checks.push(headlineCheck(work.draft));
	if (sameModel) checks.push({ id: "check_model", status: "warning", message: "The check step uses the writer's own model, so the claim check was skipped" });
	checks.push(...leftOutChecks(work));
	run.checks = checks;
	work.linkedMarkdown = linkCitations(work.draft.markdown, work.records);
	work.checked = true;
	work.translations = [];
	run.languages = (briefing.languages ?? []).slice(1).map((language) => ({ language, status: "pending" }));
	return run.languages.length ? { partial: true } : { next: "deliver" };
}

// Each section's model spend: its extract, write and check calls.
export function sectionCosts(run) {
	for (const section of run.sections ?? []) {
		section.costUsd = Math.round(run.calls.filter(({ sectionId }) => sectionId === section.id).reduce((total, { costUsd }) => total + (costUsd || 0), 0) * 1e8) / 1e8;
	}
}
