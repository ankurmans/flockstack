import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { MEMORY_TITLES, dropRepeats, memoryOf } from "../lib/briefings/repeats.js";

const story = (title, novelty, score = 80) => ({ key: title, title, score, features: { novelty } });
const recent = memoryOf([{ title: "Cat reinsurance rates fall 15% at Jan 1 renewal: Marsh", lead: true }]);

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

	test("memory keeps leads first, once each, up to its limit", () => {
		const published = Array.from({ length: MEMORY_TITLES + 10 }, (_, n) => ({ title: `Story ${n}`, lead: n === MEMORY_TITLES + 5 }));
		const memory = memoryOf([...published, { title: "Story 1", lead: false }]);
		assert.equal(memory.length, MEMORY_TITLES);
		assert.equal(memory[0].title, `Story ${MEMORY_TITLES + 5}`);
		assert.equal(new Set(memory.map(({ title }) => title)).size, MEMORY_TITLES);
	});
});
