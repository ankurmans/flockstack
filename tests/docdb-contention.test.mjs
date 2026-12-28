import assert from "node:assert/strict";
import { before, test } from "node:test";
import mongoose from "../lib/docdb/index.js";
import { setDriver, sqliteDriver } from "../lib/docdb/driver.js";

// A burst of email events increments one campaign's counters at once: every increment has to land.
const counterSchema = new mongoose.Schema({ key: { type: String, required: true }, opened: { type: Number, default: 0 } });
const Counter = mongoose.model("ContentionCounter", counterSchema);

before(async () => {
	const inner = await sqliteDriver(":memory:");
	// Yield between a read and the write that follows so writers really interleave, as they do on D1.
	setDriver({ ...inner, query: async (...args) => { await new Promise((resolve) => setImmediate(resolve)); return inner.query(...args); } });
	await Counter.init();
});

test("two hundred parallel increments of one document all land", async () => {
	const doc = await Counter.create({ key: "a" });
	await Promise.all(Array.from({ length: 200 }, () => Counter.updateOne({ _id: doc._id }, { $inc: { opened: 1 } })));
	assert.equal((await Counter.findById(doc._id).lean()).opened, 200);
});
