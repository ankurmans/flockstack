import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { writeFilingsSection } from "../lib/briefings/form-d.js";

const now = new Date("2027-01-01T11:00:00Z");
const xml = ({ type = "D", name, industry = "Insurance", sold, offered = sold, first = "2026-10-29" }) =>
	`<edgarSubmission><submissionType>${type}</submissionType><primaryIssuer><entityName>${name}</entityName><issuerAddress><city>AUSTIN</city><stateOrCountry>TX</stateOrCountry></issuerAddress></primaryIssuer><offeringData><industryGroup><industryGroupType>${industry}</industryGroupType></industryGroup><typeOfFiling><dateOfFirstSale><value>${first}</value></dateOfFirstSale></typeOfFiling><typesOfSecuritiesOffered><isEquityType>true</isEquityType></typesOfSecuritiesOffered><offeringSalesAmounts><totalOfferingAmount>${offered}</totalOfferingAmount><totalAmountSold>${sold}</totalAmountSold></offeringSalesAmounts></offeringData></edgarSubmission>`;

const filings = [
	{ name: "Leeo Inc.", sold: 8000519, offered: 10000000 },
	{ name: "Big Holdings, LLC", sold: 246104744 },
	{ name: "Nationwide PPVUL Separate Account 7", sold: 80840825 },
	{ name: "Old Program Co", sold: 5000000, first: "2017-01-01" },
	{ name: "Amended Insurance Co", sold: 5000000, type: "D/A" },
	{ name: "Tiny Insurance LLC", sold: 100000 },
	{ name: "Some Software Inc.", sold: 9000000, industry: "Other Technology" },
];

function sec() {
	const asked = [];
	const api = async (url, { contact } = {}) => {
		asked.push([url, contact]);
		if (url.startsWith("https://efts.sec.gov/")) {
			if (asked.length === 1) return { status: 500, text: "" };
			const hits = filings.map((filing, i) => ({ _id: `0000000000-26-00000${i}:primary_doc.xml`, _source: { ciks: [`000000000${i + 1}`], file_date: "2026-12-28", display_names: [filing.name] } }));
			return { status: 200, text: JSON.stringify({ hits: { hits } }) };
		}
		return { status: 200, text: xml(filings[Number(/data\/(\d+)\//.exec(url)[1]) - 1]) };
	};
	return { asked, api };
}

const run = (api, { contact = "desk@example.test", seen = async () => new Set(), work = {} } = {}) => writeFilingsSection({ section: { id: "raises", maxItems: 5 }, work, seen, api, contact, now, sleep: async () => {}, nextN: () => (work.nextN = (work.nextN ?? 0) + 1) });

describe("SEC filings", () => {
	test("new raises by insurers, largest first, each written from its filing and not repeated", async () => {
		const { asked, api } = sec();
		const work = {};
		const { records, markdown, problems } = await run(api, { work });
		assert.deepEqual(problems, []);
		assert.equal(
			markdown,
			"- **Big Holdings, LLC** of Austin, TX, sold $246.1 million of equity in a private offering that began Oct. 29 (Form D filed Dec. 28) [1]\n" +
				"- **Leeo Inc.** of Austin, TX, sold $8 million of equity in a private offering that began Oct. 29, part of a $10 million offering (Form D filed Dec. 28) [2]",
		);
		assert.equal(records[0].url, "https://www.sec.gov/Archives/edgar/data/2/000000000026000001/xslFormDX01/primary_doc.xml");
		assert.ok(asked.every(([, contact]) => contact === "desk@example.test"), "every request names the contact");
		assert.ok(!asked.some(([url]) => url.includes("000000000026000002")), "a separate account is left out before it is read");
		const again = await run(sec().api, { seen: async () => new Set(work.codeSeen) });
		assert.equal(again.records.length, 0, "what ran is not run again");
	});

	test("without a contact address nothing is asked of the SEC", async () => {
		const { asked, api } = sec();
		const { records, problems } = await run(api, { contact: "" });
		assert.equal(records.length, 0);
		assert.match(problems[0], /SEC_CONTACT_EMAIL/);
		assert.equal(asked.length, 0);
	});
});
