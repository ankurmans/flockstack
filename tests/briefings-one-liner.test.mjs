import assert from "node:assert/strict";
import { test } from "node:test";

const { extractOneLiner } = await import("../lib/briefings/extract.js");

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
