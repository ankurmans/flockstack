import assert from "node:assert/strict";
import { test } from "node:test";

const { extractOneLiner } = await import("../lib/briefings/extract.js");
const { NOTHING_HAPPENED } = await import("../lib/briefings/sections.js");
const { readablePage } = await import("../lib/briefings/readable.js");
const { isListPage } = await import("../lib/briefings/urls.js");

const story = { key: "s1", title: "A story", sources: [{ url: "https://news.example.com/story" }] };
const extract = (answer, head = "") =>
	extractOneLiner({
		story,
		n: 1,
		since: "2026-12-31T00:00:00Z",
		fetcher: { get: async (url) => ({ url, text: `<html><head>${head}</head><body><p>${"An insurance story told in full. ".repeat(20)}</p></body></html>` }), isBlocked: () => false },
		resolved: {},
		key: { provider: "groq" },
		model: "m",
		models: { text: async () => ({ json: { what: "Something happened.", date: "", ...answer } }) },
	});

test("a line that names nobody is left out", async () => {
	assert.ok((await extract({ entities: ["insurer"] })).dropped);
	assert.ok((await extract({ entities: ["professional liability insurer"] })).dropped);
	assert.ok((await extract({ entities: ["Acme"] })).record);
});

test("on an undated page, a day long before the window is old news", async () => {
	assert.ok((await extract({ entities: ["Acme"], date: "Sept. 3, 2026" })).stale);
	assert.ok((await extract({ entities: ["Acme"], date: "2026-07-01" })).stale);
	assert.ok((await extract({ entities: ["Acme"], date: "December 20, 2026" })).record);
	assert.ok((await extract({ entities: ["Acme"], date: "January 1, 2027" })).record);
	assert.ok((await extract({ entities: ["Acme"], date: "third quarter 2026" })).record);
	assert.ok((await extract({ entities: ["Acme"], date: "September 30, 2026" }, '<meta property="article:published_time" content="2026-12-31T09:00:00Z">')).record, "the page's own date is trusted");
});

test("a lead that says nothing happened is recognised, and one with news is not", () => {
	assert.match("## Lead\n\nNo commercial\u2011line announcements or capacity moves were reported on Jan 1 2027.", NOTHING_HAPPENED);
	assert.match("There were no new filings released today.", NOTHING_HAPPENED);
	assert.doesNotMatch("## Lead\n\n**Howden** reported that pricing fell 15%.", NOTHING_HAPPENED);
	assert.doesNotMatch("North American rates fell, Howden reported.", NOTHING_HAPPENED);
});

test("entries each under their own date are a list, unless the page is an article", () => {
	const body = ["December 30, 2026", "December 23, 2026", "Monday, December 21, 2026"].map((day, i) => `<p>${day}</p><p>Entry number ${i} about a company.</p>`).join("");
	const read = (head) => readablePage(`<html><head>${head}</head><body><article>${body}</article></body></html>`, "https://news.example.com/news/one").isList;
	assert.equal(read(""), true);
	assert.equal(read('<meta property="og:type" content="article">'), false);
});

test("a home page with a tracking query is still a home page, and a numbered post is not", () => {
	assert.equal(isListPage("https://dfs.example.gov/?a1=8&footer=0"), true);
	assert.equal(isListPage("https://blog.example.com/?p=123"), false);
});
