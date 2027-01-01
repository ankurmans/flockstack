import { pageFigures } from "./text.js";
import { sha256Hex } from "./urls.js";

// A "filings" section (docs/BRIEFINGS-DESIGN.md, SEC filings): money insurance companies told the SEC they sold in a private
// offering (Form D), often before they announce it. Written by code from the filing's own fields, so no figure passes through
// a model. The SEC answers automated readers that name a contact address: SEC_CONTACT_EMAIL, without which nothing is asked.
export const FORM_D = { windowDays: 7, freshDays: 120, minSold: 500_000, lookups: 40, gapMs: 150, tries: 3, bytes: 2_000_000 };

const SEARCH = "https://efts.sec.gov/LATEST/search-index";
// Insurers file for the investment accounts inside their life policies under the same industry.
const ACCOUNTS = /separate account|variable (life|annuity|account)|\bfund\b|\bseries of\b/i;
const INSURER = /insur|underwrit|assur/i;
const MONTHS = ["Jan.", "Feb.", "March", "April", "May", "June", "July", "Aug.", "Sept.", "Oct.", "Nov.", "Dec."];

const day = (date) => date.toISOString().slice(0, 10);
const shortDay = (iso) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`;
const unescapeXml = (text) => text.replace(/&amp;/g, "&").replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const tag = (xml, name) => unescapeXml(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml)?.[1]?.trim() ?? "");
const titleCase = (text) => (text === text.toUpperCase() ? text.toLowerCase().replace(/\b[a-z]/g, (letter) => letter.toUpperCase()) : text);

export function money(amount) {
	if (amount >= 1e9) return `$${(amount / 1e9).toFixed(1).replace(/\.0$/, "")} billion`;
	if (amount >= 1e6) return `$${(amount / 1e6).toFixed(1).replace(/\.0$/, "")} million`;
	return `$${Math.round(amount / 1000)},000`;
}

// The fields of a Form D's primary_doc.xml that a line is written from.
export function parseFormD(xml) {
	const amounts = tag(xml, "offeringSalesAmounts");
	const address = tag(xml, "issuerAddress");
	return {
		type: tag(xml, "submissionType"),
		name: tag(xml, "entityName"),
		industry: tag(xml, "industryGroupType"),
		pooled: tag(xml, "isPooledInvestmentFundType") === "true",
		equity: tag(xml, "isEquityType") === "true",
		debt: tag(xml, "isDebtType") === "true",
		sold: Number(tag(amounts, "totalAmountSold")) || 0,
		// "Indefinite" for an offering with no set size.
		offered: Number(tag(amounts, "totalOfferingAmount")) || 0,
		firstSale: tag(tag(xml, "dateOfFirstSale"), "value"),
		city: titleCase(tag(address, "city")),
		state: tag(address, "stateOrCountry"),
	};
}

export function isNewRaise(filing, now) {
	if (filing.type !== "D" || filing.pooled || filing.industry === "Pooled Investment Fund" || ACCOUNTS.test(filing.name)) return false;
	if (filing.industry !== "Insurance" && !INSURER.test(filing.name)) return false;
	const firstSale = Date.parse(filing.firstSale);
	return filing.sold >= FORM_D.minSold && now - firstSale <= FORM_D.freshDays * 86_400_000;
}

// "- **LEEO Inc.** of Austin, TX, sold $8 million of equity in a private offering that began Oct. 29, part of a $10 million
// round (Form D filed Dec. 28) [4]"
export function filingLine(filing, n) {
	const security = filing.equity ? "equity" : filing.debt ? "debt" : "securities";
	const place = filing.city && filing.state ? ` of ${filing.city}, ${filing.state},` : "";
	const round = filing.offered > filing.sold ? `, part of a ${money(filing.offered)} offering` : "";
	return `- **${filing.name}**${place} sold ${money(filing.sold)} of ${security} in a private offering that began ${shortDay(filing.firstSale)}${round} (Form D filed ${shortDay(filing.filed)}) [${n}]`;
}

export function filingRecord(filing, n, sectionId) {
	const text = filingLine(filing, n).replace(/^- /, "").replace(/\*\*/g, "").replace(/ \[\d+\]$/, "");
	return {
		n,
		kind: "brief",
		format: "filings",
		sectionId,
		storyKey: filing.key,
		title: text.slice(0, 200),
		url: filing.url,
		label: "sec.gov",
		primaryUrl: null,
		sourceKind: "primary",
		company: filing.name,
		origin: "",
		sources: [{ url: filing.url, publisher: "SEC", sourceKind: "primary" }],
		readOriginal: true,
		coverage: [],
		entities: [filing.name],
		what: text,
		who: [filing.name],
		when: filing.filed,
		facts: [`${filing.name} reported ${money(filing.sold)} sold in Form D filed ${filing.filed}`, `Date of first sale: ${filing.firstSale}`],
		numbers: [],
		quotes: [],
		pageNumbers: pageFigures(text),
	};
}

// The SEC's search answers 500 now and then for a request it answers a moment later.
async function ask(url, { api, contact, sleep }) {
	let response;
	for (let attempt = 0; attempt < FORM_D.tries; attempt += 1) {
		await sleep(FORM_D.gapMs * (1 + attempt * 10));
		response = await api(url, { contact, bytes: FORM_D.bytes });
		if (response.status < 500) break;
	}
	if (response.status !== 200) throw new Error(`The SEC answered ${response.status}`);
	return response.text;
}

// { records, markdown, problems } in one pass: a search of the week's Form D filings that mention insurance, then each one's
// own XML. What can't be read is noted and left out: it never holds the issue.
export async function writeFilingsSection({ section, work, seen, api, contact, now, sleep, nextN }) {
	const nothing = (problem) => ({ records: [], markdown: "", problems: problem ? [problem] : [] });
	if (!contact) return nothing("SEC filings need SEC_CONTACT_EMAIL set on the engine, which the SEC asks of automated readers");
	const problems = [];
	let hits;
	try {
		const query = new URLSearchParams({ q: '"insurance"', forms: "D", dateRange: "custom", startdt: day(new Date(now - FORM_D.windowDays * 86_400_000)), enddt: day(now) });
		hits = JSON.parse(await ask(`${SEARCH}?${query}`, { api, contact, sleep })).hits?.hits ?? [];
	} catch (error) {
		return nothing(String(error?.message ?? error).slice(0, 120));
	}
	const listed = [];
	for (const { _id, _source: source } of hits) {
		const [accession, document] = String(_id).split(":");
		const cik = String(source?.ciks?.[0] ?? "").replace(/^0+/, "");
		if (!/^[\d-]+$/.test(accession) || !/^\d+$/.test(cik) || !/^[\w.-]+\.xml$/.test(document ?? "")) continue;
		if (ACCOUNTS.test(source.display_names?.[0] ?? "")) continue;
		const folder = `https://www.sec.gov/Archives/edgar/data/${cik}/${accession.replace(/-/g, "")}`;
		listed.push({ cik, accession, filed: source.file_date, xml: `${folder}/${document}`, url: `${folder}/xslFormDX01/${document}` });
	}
	const keyed = await Promise.all(listed.map(async (entry) => ({ ...entry, key: await sha256Hex(`form-d\n${entry.accession}`) })));
	const ran = await seen(keyed.map(({ key }) => key));
	const byCompany = new Map();
	for (const entry of keyed.filter(({ key }) => !ran.has(key)).slice(0, FORM_D.lookups)) {
		try {
			const filing = { ...parseFormD(await ask(entry.xml, { api, contact, sleep })), filed: entry.filed, url: entry.url, key: entry.key };
			if (isNewRaise(filing, now) && !(byCompany.get(entry.cik)?.sold >= filing.sold)) byCompany.set(entry.cik, filing);
		} catch (error) {
			problems.push(String(error?.message ?? error).slice(0, 120));
		}
	}
	const filings = [...byCompany.values()].sort((a, b) => b.sold - a.sold).slice(0, section.maxItems);
	const records = filings.map((filing) => filingRecord(filing, nextN(), section.id));
	work.codeSeen = [...(work.codeSeen ?? []), ...filings.map(({ key }) => key)];
	return { records, markdown: records.map((record, index) => filingLine(filings[index], record.n)).join("\n"), problems };
}
