import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { faultyParagraphs, finishedChecks } from "../lib/briefings/check.js";
import { hiringMoves, parseBoard, readBoard, recentRoles, roleOf, writeHiringSection } from "../lib/briefings/hiring.js";

const now = new Date("2027-01-04T10:30:00Z");
const ago = (days) => new Date(now - days * 24 * 60 * 60_000).toISOString();
const job = (title, days, id = title) => ({ title, location: "Chicago, IL", url: `https://jobs.ashbyhq.com/acme/${encodeURIComponent(id)}`, postedAt: ago(days) });
const answer = (body, ok = true) => ({ ok, status: ok ? 200 : 429, json: async () => body });

describe("hiring", () => {
	test("only the four boards' own hosts are boards", () => {
		assert.deepEqual(parseBoard("https://travelers.wd5.myworkdayjobs.com/en-US/External"), { kind: "workday", host: "travelers.wd5.myworkdayjobs.com", tenant: "travelers", site: "External" });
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

	test("a Workday board is paged, and its ages in words become dates", async () => {
		const asked = [];
		const fetchImpl = async (url, init) => {
			const { offset } = JSON.parse(init.body);
			asked.push(offset);
			return answer({ total: offset ? 0 : 21, jobPostings: [{ title: offset ? "Marine Underwriter" : "Cargo Underwriter", postedOn: offset ? "Posted 30+ Days Ago" : "Posted Yesterday", locationsText: "2 Locations", externalPath: `/job/x_${offset}` }] });
		};
		const postings = await readBoard(parseBoard("https://acme.wd1.myworkdayjobs.com/Careers"), { fetchImpl, now, sleep: async () => {} });
		assert.deepEqual(asked, [0, 20]);
		assert.equal(postings[0].url, "https://acme.wd1.myworkdayjobs.com/en-US/Careers/job/x_0");
		assert.deepEqual((await recentRoles("Acme", postings, now)).map(({ title, location }) => [title, location]), [["Cargo Underwriter", ""]]);
	});

	test("the section is written from the boards, one a pass, and passes the checks; a board that fails is left out", async () => {
		const fetchImpl = async (url) => (url.includes("/acme") ? answer({ jobs: [job("Surety Underwriter II", 1), job("Surety Underwriter III", 1)].map(({ title, location, url: jobUrl, postedAt }) => ({ title, location, jobUrl, publishedAt: postedAt })) }) : answer({}, false));
		const work = {};
		let n = 4;
		const args = { section: { id: "hiring", maxItems: 5 }, boards: [{ company: "Acme", url: "https://jobs.ashbyhq.com/acme" }, { company: "Down", url: "https://jobs.ashbyhq.com/down" }], work, seen: async () => new Set(), fetchImpl, now, sleep: async () => {}, nextN: () => (n += 1) };
		assert.equal(await writeHiringSection(args), null);
		assert.equal(await writeHiringSection(args), null);
		const { records, markdown, problems } = await writeHiringSection(args);
		assert.equal(markdown, "- **Acme** posted 2 new surety roles, among them Surety Underwriter II and Surety Underwriter III [5]");
		assert.deepEqual(problems, ["Down: The job board answered 429"]);
		assert.deepEqual(faultyParagraphs(markdown, records), {});
		assert.equal(finishedChecks(markdown).some(({ status }) => status === "blocker"), false);
		assert.equal(work.hiringSeen.length, 3);
	});
});
