import { FINAL_STATUSES } from "./fetch.js";
import { pageFigures } from "./text.js";
import { sha256Hex } from "./urls.js";

// A "hiring" section (docs/BRIEFINGS-DESIGN.md, Hiring): written by code from the companies' own job boards, not from news.
// It reports moves, not open roles: postings of the last two weeks that no earlier issue used, grouped by company and line of
// business, and only a leader role or several roles in one line. A company's line that ran is quiet while BriefingSeen keeps
// it (SEEN_RETENTION_DAYS), so the section changes from issue to issue.
// workdayTerms: a Workday list shows 20 roles a search, mostly by relevance, so the second term is there for the leaders.
export const HIRING = { windowDays: 14, minCluster: 2, listBytes: 5_000_000, workdayTerms: ["underwriter", "underwriting director"] };

const ROLE = /underwrit|actuar|program (manager|director|leader)|practice (lead|leader)\b|head of claims|chief claims/i;
const NOT_A_ROLE = /\b(intern|internship|trainee|early career|development program|apprentice|summer|graduate|junior|assistant|technician|technical program|associate underwriter|operations)\b/i;
// A carrier's grade for a senior underwriter, not someone who leads.
const GRADE = /consulting director/gi;
const LEADER = /\b(head|chief|president|svp|evp|avp|rvp|vp|vice president|director|practice lead|practice leader)\b/i;

// First match wins, so the narrower lines come first: healthcare professional liability is healthcare.
const LINES = [
	["reinsurance", /reinsurance|\btreaty\b|facultative/i],
	["cyber", /cyber|tech(nology)? e&o/i],
	["surety", /surety|\bbonds?\b/i],
	["M&A", /m&a|transactional|representations|warranty/i],
	["healthcare", /health ?care|medical|medmal|life science/i],
	["environmental", /environmental|pollution/i],
	["energy", /\b(energy|oil|gas|power|renewables?)\b/i],
	["construction", /construction|\bwrap\b|builder/i],
	["marine", /marine|cargo/i],
	["aviation", /aviation|aerospace/i],
	["credit and political risk", /political risk|trade credit|credit/i],
	["agriculture", /agri|\bfarm|\bcrop/i],
	["workers' comp", /workers'? ?comp/i],
	["auto and transportation", /\bauto\b|transportation|fleet|trucking/i],
	["accident and health", /accident|a&h|stop loss/i],
	["management liability", /management liability|d&o|financial (institutions|lines)|fidelity|\bcrime\b/i],
	["professional liability", /professional|e&o|errors (and|&) omissions/i],
	["excess casualty", /excess (casualty|liability)|umbrella/i],
	["casualty", /casualty|general liability/i],
	["property", /property/i],
	["programs", /program/i],
	["personal lines", /personal lines|homeowners/i],
];

export function roleOf(title) {
	if (!ROLE.test(title) || NOT_A_ROLE.test(title)) return null;
	return { line: LINES.find(([, pattern]) => pattern.test(title))?.[0] ?? "general", leader: LEADER.test(title.replace(GRADE, "")) };
}

// A careers page address -> the board it is, or null. Only the four boards' own hosts are ever asked.
export function parseBoard(address) {
	let url;
	try {
		url = new URL(String(address ?? "").trim());
	} catch {
		return null;
	}
	if (url.protocol !== "https:" || url.port) return null;
	const host = url.hostname.toLowerCase();
	const path = url.pathname.split("/").filter(Boolean);
	const slug = path[0] && /^[\w.-]+$/.test(path[0]) ? path[0] : null;
	if (host === "boards.greenhouse.io" || host === "job-boards.greenhouse.io") return slug && { kind: "greenhouse", slug };
	if (host === "jobs.ashbyhq.com") return slug && { kind: "ashby", slug };
	if (host === "jobs.lever.co") return slug && { kind: "lever", slug };
	const tenant = /^([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com$/.exec(host)?.[1];
	if (!tenant) return null;
	const site = /^[a-z]{2}-[A-Z]{2}$/.test(path[0] ?? "") ? path[1] : path[0];
	// The careers list itself, searched once a term.
	return site && /^[\w.-]+$/.test(site) ? { kind: "workday", host, listings: HIRING.workdayTerms.map((term) => `https://${host}/${site}?q=${encodeURIComponent(term)}`) } : null;
}

// Workday gives an age in words ("Posted 3 Days Ago", "Posted 30+ Days Ago"), not a date.
function workdayDate(postedOn, now) {
	const text = String(postedOn ?? "");
	const days = /today/i.test(text) ? 0 : /yesterday/i.test(text) ? 1 : Number(/(\d+)\+? days? ago/i.exec(text)?.[1] ?? NaN);
	return Number.isFinite(days) ? new Date(now.getTime() - days * 86_400_000).toISOString() : null;
}

// A Workday address carries the title when the list leaves it out: "Underwriter--Programs_R-7975" is "Underwriter, Programs".
function titleFromAddress(url) {
	const slug = decodeURIComponent(new URL(url).pathname.split("/").at(-1)).replace(/_[A-Z]{0,5}\d*-?\d[\w-]*$/, "");
	return slug.replace(/---/g, "\u0000").replace(/--/g, ", ").replace(/-/g, " ").replace(/\u0000/g, " - ").replace(/[\s,]+$/, "");
}

// A Workday careers list as Markdown, one bullet a role: a "### title" when the page gives one, "locations", "posted on" and
// the requisition id, which is also the end of the role's link.
export function workdayPostings({ text, links }, board, now) {
	const byId = new Map();
	for (const link of links ?? []) {
		const url = String(link).split("?")[0];
		const id = url.startsWith(`https://${board.host}/`) && /\/job\/.*_([A-Z]{0,5}\d*-?\d[\w-]*?)(?:-\d)?$/.exec(url)?.[1];
		if (id) byId.set(id, url);
	}
	return String(text ?? "")
		.split(/^\* /m)
		.flatMap((entry) => {
			// "+ R-8573" or "+ JR26-5651"; the "+ 1" after some is a count of further ids.
			const id = /^\s*\+ (?=[\w-]*\d)([\w-]{4,})\s*$/m.exec(entry)?.[1];
			const url = id && byId.get(id);
			if (!url) return [];
			const field = (name) => new RegExp(`${name}\\**:?\\**\\s+([^\\n]+)`, "i").exec(entry)?.[1]?.trim();
			return [{ title: /^### (.+)$/m.exec(entry)?.[1]?.trim() ?? titleFromAddress(url), location: field("locations"), url, postedAt: workdayDate(field("posted on"), now) }];
		});
}

// One company's postings: [{ title, location, url, postedAt }]. Greenhouse, Ashby and Lever publish their lists for anyone to
// read (api). Workday's careers page is built by script, so it is read through the search key's fetch (open), which is paced,
// follows robots.txt and gives up on a site that refuses it.
export async function readBoard(board, { api, open, now }) {
	if (board.kind === "workday") {
		const postings = new Map();
		let read = 0;
		for (const listing of board.listings) {
			const page = await open(listing);
			if (!page) continue;
			read += 1;
			for (const posting of workdayPostings(page, board, now)) postings.set(posting.url, posting);
		}
		if (!read) throw new Error("Its careers page couldn't be read: that needs a TinyFish search key, and the page has to allow it");
		return [...postings.values()];
	}
	const address = { greenhouse: `https://boards-api.greenhouse.io/v1/boards/${board.slug}/jobs`, ashby: `https://api.ashbyhq.com/posting-api/job-board/${board.slug}`, lever: `https://api.lever.co/v0/postings/${board.slug}?mode=json` }[board.kind];
	const response = await api(address, { headers: { accept: "application/json" }, bytes: HIRING.listBytes });
	if (response.status !== 200) throw Object.assign(new Error(`The job board answered ${response.status}`), { status: response.status });
	const json = JSON.parse(response.text);
	if (board.kind === "greenhouse") return (json.jobs ?? []).map((job) => ({ title: job.title, location: job.location?.name, url: job.absolute_url, postedAt: job.first_published }));
	if (board.kind === "ashby") return (json.jobs ?? []).filter((job) => job.isListed !== false).map((job) => ({ title: job.title, location: job.location, url: job.jobUrl, postedAt: job.publishedAt }));
	return (Array.isArray(json) ? json : []).map((job) => ({ title: job.text, location: job.categories?.location, url: job.hostedUrl, postedAt: job.createdAt ? new Date(job.createdAt).toISOString() : null }));
}

const plain = (text, length) =>
	String(text ?? "")
		.replace(/[[\]*_`<>"“”|]/g, "")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, length)
		.trim();

// The underwriting postings of the window, as the run keeps them until every board is read.
export async function recentRoles(company, postings, now) {
	const cutoff = now.getTime() - HIRING.windowDays * 86_400_000;
	const recent = [];
	for (const posting of postings) {
		const title = plain(posting.title, 100);
		const role = roleOf(title);
		const at = Date.parse(posting.postedAt ?? "");
		if (!role || !posting.url?.startsWith("https://") || !(at >= cutoff)) continue;
		const location = /^\d+ locations$/i.test(posting.location ?? "") ? "" : plain(posting.location, 40);
		recent.push({ company: plain(company, 80), title, location, url: posting.url, at, ...role, hash: await sha256Hex(posting.url) });
	}
	return recent;
}

export const moveKey = ({ company, line }) => sha256Hex(`hiring:${company.toLowerCase()}:${line}`);

// The moves worth an item, best first, one a company: a leader role, or several new roles in one line. seen: the posting and
// company-line hashes earlier issues used.
export async function hiringMoves(postings, { seen, max }) {
	const groups = new Map();
	for (const posting of postings) {
		if (seen.has(posting.hash)) continue;
		const id = `${posting.company}\n${posting.line}`;
		(groups.get(id) ?? groups.set(id, []).get(id)).push(posting);
	}
	const moves = [];
	for (const roles of groups.values()) {
		const { company, line } = roles[0];
		roles.sort((a, b) => b.leader - a.leader || b.at - a.at);
		const led = roles[0].leader;
		if (!led && (roles.length < HIRING.minCluster || line === "general")) continue;
		const key = await moveKey({ company, line });
		if (!seen.has(key)) moves.push({ company, line, roles, led, key });
	}
	moves.sort((a, b) => b.led - a.led || b.roles.length - a.roles.length || b.roles[0].at - a.roles[0].at);
	const companies = new Set();
	return moves.filter(({ company }) => !companies.has(company) && companies.add(company)).slice(0, max);
}

// "**CNA** is hiring for 3 surety roles, among them X and Y [4]"
export function hiringLine({ company, line, roles }, n) {
	const name = line === "general" ? "underwriting" : line;
	const [first, second] = [...new Set(roles.map(({ title }) => title))];
	const place = roles.length === 1 && roles[0].location ? `, based in ${roles[0].location}` : "";
	const article = /^([aeio]|M&A)/i.test(name) ? "an" : "a";
	const said =
		roles.length === 1
			? `is hiring ${article} ${name} leader: ${first}${place}`
			: second
				? `is hiring for ${roles.length} ${name} roles, among them ${first} and ${second}`
				: `is hiring for ${roles.length} ${name} openings titled ${first}`;
	return `- **${company}** ${said} [${n}]`;
}

export function hiringRecord(move, n, sectionId) {
	const line = hiringLine(move, n);
	const text = line.replace(/^- /, "").replace(/\*\*/g, "").replace(/ \[\d+\]$/, "");
	const first = move.roles[0];
	return {
		n,
		kind: "brief",
		format: "hiring",
		sectionId,
		storyKey: move.key,
		title: text.slice(0, 200),
		url: first.url,
		label: new URL(first.url).hostname,
		primaryUrl: null,
		sourceKind: "primary",
		company: move.company,
		origin: "",
		sources: move.roles.map(({ url }) => ({ url, publisher: move.company, sourceKind: "primary" })),
		readOriginal: true,
		coverage: [],
		entities: [move.company],
		what: text,
		who: [move.company],
		when: new Date(first.at).toISOString().slice(0, 10),
		facts: move.roles.slice(0, 10).map(({ title, location }) => `${move.company} posted the role "${title}"${location ? ` in ${location}` : ""}`),
		numbers: [],
		quotes: [],
		// The line is written by code from the board's own list, so its figures (a count of roles) are the board's.
		pageNumbers: pageFigures(text),
		line,
	};
}

// One board a pass, so a run cut off goes on where it was. Answers null until every board is read, then { records, markdown,
// problems }. A board that fails is noted and left out: it never holds the issue.
export async function writeHiringSection({ section, boards, work, seen, api, open, now, nextN }) {
	const state = ((work.hiring ??= {})[section.id] ??= { next: 0, roles: [], problems: [] });
	const entry = boards[state.next];
	if (entry) {
		const board = parseBoard(entry.url);
		try {
			if (!board) throw new Error("Not a Greenhouse, Ashby, Lever or Workday careers page");
			// A 401, 403 or 429 is final (lib/briefings/fetch.js): that kind of board isn't asked again this run.
			if (!state.refused?.includes(board.kind)) state.roles.push(...(await recentRoles(entry.company, await readBoard(board, { api, open, now }), now)));
			else state.problems.push(`${entry.company}: not asked, as ${board.kind} had already refused this run`);
		} catch (error) {
			if (FINAL_STATUSES.has(error?.status)) (state.refused ??= []).push(board.kind);
			state.problems.push(`${entry.company}: ${String(error?.message ?? error).slice(0, 120)}`);
		}
		state.next += 1;
		return null;
	}
	const hashes = [...state.roles.map(({ hash }) => hash), ...(await Promise.all(state.roles.map(moveKey)))];
	const moves = await hiringMoves(state.roles, { seen: await seen([...new Set(hashes)]), max: section.maxItems });
	const records = moves.map((move) => hiringRecord(move, nextN(), section.id));
	// What ran is remembered with the run's other stories (markSeen): these postings, and this company's line.
	work.hiringSeen = [...(work.hiringSeen ?? []), ...moves.flatMap(({ key, roles }) => [key, ...roles.map(({ hash }) => hash)])];
	const markdown = records.map((record, index) => hiringLine(moves[index], record.n)).join("\n");
	return { records, markdown, problems: state.problems };
}
