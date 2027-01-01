import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { faultyParagraphs, finishedChecks } from "../lib/briefings/check.js";
import { hiringMoves, parseBoard, readBoard, recentRoles, roleOf, writeHiringSection } from "../lib/briefings/hiring.js";

const now = new Date("2027-01-04T10:30:00Z");
const ago = (days) => new Date(now - days * 24 * 60 * 60_000).toISOString();
const job = (title, days, id = title) => ({ title, location: "Chicago, IL", url: `https://jobs.ashbyhq.com/acme/${encodeURIComponent(id)}`, postedAt: ago(days) });
const answer = (body, status = 200) => ({ status, text: JSON.stringify(body) });

describe("hiring", () => {
	test("a carrier's consulting director is a senior underwriter, not a leader", () => {
		assert.equal(roleOf("Underwriting Consulting Director (Surety)").leader, false);
		assert.equal(roleOf("VP, Surety Underwriting").leader, true);
	});

	test("only the four boards' own hosts are boards", () => {
		assert.deepEqual(parseBoard("https://travelers.wd5.myworkdayjobs.com/en-US/External"), { kind: "workday", host: "travelers.wd5.myworkdayjobs.com", listings: ["https://travelers.wd5.myworkdayjobs.com/External?q=underwriter", "https://travelers.wd5.myworkdayjobs.com/External?q=underwriting%20director"] });
		assert.deepEqual(parseBoard("https://job-boards.greenhouse.io/coalition/jobs/1"), { kind: "greenhouse", slug: "coalition" });
		assert.equal(parseBoard("https://jobs.ashbyhq.com.evil.example/acme"), null);
		assert.equal(parseBoard("http://jobs.lever.co/acme"), null);
		assert.equal(parseBoard("https://example.com/careers"), null);
	});

	test("underwriting roles are read with their line and seniority, junior ones are not", () => {
		assert.deepEqual(roleOf("Senior Underwriter, Healthcare Professional Liability"), { line: "healthcare", leader: false });
		assert.deepEqual(roleOf("VP, Practice Leader, Cyber Underwriting"), { line: "cyber", leader: true });
		assert.equal(roleOf("Underwriting Intern"), null);
		assert.equal(roleOf("Technical Program Manager"), null);
		assert.equal(roleOf("Software Engineer"), null);
	});

	test("a move is a leader or several roles in a line, one a company, and one that ran stays quiet", async () => {
		const roles = [
			...(await recentRoles("Acme", [job("Surety Underwriter", 1), job("Senior Surety Underwriter", 2), job("Property Underwriter", 1), job("Old Surety Underwriter", 20)], now)),
			...(await recentRoles("Beta", [job("Head of Cyber Underwriting", 3, "beta-cyber")], now)),
			...(await recentRoles("Gamma", [job("Underwriter", 1, "g1"), job("Senior Underwriter", 1, "g2"), job("Marine Underwriter", 1, "g3")], now)),
		];
		const moves = await hiringMoves(roles, { seen: new Set(), max: 5 });
		assert.deepEqual(moves.map(({ company, line, roles: own }) => [company, line, own.length]), [["Beta", "cyber", 1], ["Acme", "surety", 2]]);
		const ran = new Set(moves.flatMap(({ key }) => [key]));
		assert.deepEqual(await hiringMoves(roles, { seen: ran, max: 5 }), []);
	});

	test("a Workday list is read through the fetch: titles from the page or the address, ages in words as dates", async () => {
		const host = "https://acme.wd1.myworkdayjobs.com/en-US/Careers/job/Atlanta-GA";
		const text = [
			"3 JOBS FOUND\n",
			"* ### Underwriting Director (Surety)\n\n  **locations**:   Atlanta, GA, USA\n\n  **posted on**:   Posted 2 Days Ago\n\n  + R-8573",
			"* **locations**:   3 Locations\n\n  **posted on**:   Posted Yesterday\n\n  + R2627971\n  + 1",
			"* ### Program Underwriter\n\n  **locations**:   Chicago\n\n  **posted on**:   Posted Today\n\n  + JR26-5803",
			"* ### Marine Underwriter\n\n  **locations**:   London\n\n  **posted on**:   Posted 30+ Days Ago\n\n  + R-1000\n\n1 - 3 of 3 jobs",
		].join("\n");
		const links = [`${host}/Underwriting-Director--Surety-_R-8573?q=underwriter`, `${host}/Underwriter--Wholesale-Property---Navigators_R2627971?q=underwriter`, `${host}/Marine-Underwriter_R-1000-1?q=underwriter`, `${host}/Program-Underwriter_JR26-5803?q=underwriter`, "https://elsewhere.example/job/x_R-8573"];
		const asked = [];
		const open = async (url) => (asked.push(url), { text, links });
		const board = parseBoard("https://acme.wd1.myworkdayjobs.com/Careers");
		const roles = await recentRoles("Acme", await readBoard(board, { open, now }), now);
		assert.deepEqual(asked, ["https://acme.wd1.myworkdayjobs.com/Careers?q=underwriter", "https://acme.wd1.myworkdayjobs.com/Careers?q=underwriting%20director"]);
		assert.deepEqual(roles.map(({ title, location, url }) => [title, location, url]), [
			["Underwriting Director (Surety)", "Atlanta, GA, USA", `${host}/Underwriting-Director--Surety-_R-8573`],
			["Underwriter, Wholesale Property - Navigators", "", `${host}/Underwriter--Wholesale-Property---Navigators_R2627971`],
			["Program Underwriter", "Chicago", `${host}/Program-Underwriter_JR26-5803`],
		]);
		await assert.rejects(readBoard(board, { open: async () => null, now }), /couldn't be read/);
	});

	test("the section is written from the boards, one a pass, and passes the checks; a board that fails is left out", async () => {
		const api = async (url) => (url.includes("/acme") ? answer({ jobs: [job("Surety Underwriter II", 1), job("Surety Underwriter III", 1)].map(({ title, location, url: jobUrl, postedAt }) => ({ title, location, jobUrl, publishedAt: postedAt })) }) : answer({}, 429));
		const work = {};
		let n = 4;
		const args = { section: { id: "hiring", maxItems: 5 }, boards: [{ company: "Acme", url: "https://jobs.ashbyhq.com/acme" }, { company: "Down", url: "https://jobs.ashbyhq.com/down" }], work, seen: async () => new Set(), api, now, nextN: () => (n += 1) };
		assert.equal(await writeHiringSection(args), null);
		assert.equal(await writeHiringSection(args), null);
		const { records, markdown, problems } = await writeHiringSection(args);
		assert.equal(markdown, "- **Acme** is hiring for 2 surety roles, among them Surety Underwriter II and Surety Underwriter III [5]");
		assert.deepEqual(problems, ["Down: The job board answered 429"]);
		assert.deepEqual(faultyParagraphs(markdown, records), {});
		assert.equal(finishedChecks(markdown).some(({ status }) => status === "blocker"), false);
		assert.equal(work.hiringSeen.length, 3);
	});
});
