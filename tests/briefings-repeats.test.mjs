import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { MEMORY_TITLES, dropRepeats, memoryOf } from "../lib/briefings/repeats.js";

const story = (title, novelty, score = 80) => ({ key: title, title, score, features: { novelty } });
const now = new Date("2027-01-04T10:30:00Z");
const ran = (title, days, extra = {}) => ({ title, at: new Date(now - days * 24 * 60 * 60_000), ...extra });
const recent = memoryOf([ran("Cat reinsurance rates fall 15% at Jan 1 renewal: Marsh", 1, { lead: true })], { now });

describe("repeats", () => {
	test("the same story from another outlet is dropped, and one that moved things on leads", () => {
		const { stories, repeated } = dropRepeats([story("Rates fall 15-20%: Aon", 0.16, 95), story("A small update", 0.4, 90), story("Cyber demand rises", 0.7)], { recent, minScore: 60 });
		assert.deepEqual(repeated.map(({ title }) => title), ["Rates fall 15-20%: Aon"]);
		assert.deepEqual(stories.map(({ title }) => title), ["Cyber demand rises", "A small update"]);
	});

	test("a headline already run is dropped whatever it scored, with or without the outlet's name on it", () => {
		const { stories } = dropRepeats([story("Cat reinsurance rates fall 15% at Jan 1 renewal: Marsh - Business Insurance", null)], { recent, minScore: 60 });
		assert.deepEqual(stories, []);
	});

	test("a first issue drops nothing", () => {
		assert.equal(dropRepeats([story("Anything", 0)], { recent: [], minScore: 60 }).stories.length, 1);
	});

	test("memory keeps leads, figures and rating actions for two weeks and the rest for one", () => {
		const published = [ran("A brief from yesterday", 1), ran("A brief from last week", 10), ran("A figure", 10, { sectionId: "by-the-numbers" }), ran("A downgrade", 12, { sectionId: "ratings-distress" }), ran("An old lead", 20, { lead: true })];
		assert.deepEqual(memoryOf(published, { now }).map(({ title }) => title), ["A figure", "A downgrade", "A brief from yesterday"]);
	});

	test("a headline from three weeks ago stays out, and memory has a limit", () => {
		assert.deepEqual(dropRepeats([story("An old lead", 0.9)], { published: [ran("An old lead", 20)], minScore: 60 }).stories, []);
		const many = Array.from({ length: MEMORY_TITLES + 10 }, (_, n) => ran(`Story ${n}`, 1));
		assert.equal(memoryOf(many, { now }).length, MEMORY_TITLES);
	});
});
