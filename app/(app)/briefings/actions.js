"use server";

import { revalidatePath } from "next/cache";
import { runDashboardAction, toFormError } from "@/lib/actions/dashboard";

const STEPS = ["query", "triage", "extract", "write", "check", "translate"];

function refresh(id) {
	revalidatePath("/briefings");
	if (id) revalidatePath(`/briefings/${id}`);
}

// One host per line or comma, as the form's text boxes take them.
function readHosts(value) {
	return String(value ?? "")
		.split(/[\s,]+/)
		.map((host) => host.trim())
		.filter(Boolean);
}

// The form's sections as the actions take them: in the form's order, each with a stable id (its own, or one made from its title).
function readSections(values) {
	const taken = new Set();
	return (Array.isArray(values) ? values : [])
		.filter((section) => String(section?.title ?? "").trim())
		.map((section) => {
			const base = String(section.id || section.title).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 36) || "section";
			let id = base;
			for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
			taken.add(id);
			const optional = (value) => (value === "" || value === null || value === undefined ? null : Number(value));
			return {
				id,
				title: String(section.title),
				purpose: String(section.purpose ?? ""),
				format: ["sentences", "hiring", "filings"].includes(section.format) ? section.format : "one-liners",
				maxItems: Number(section.maxItems),
				budgetShare: optional(section.budgetShare),
				priority: optional(section.priority),
				icon: section.icon ? String(section.icon) : null,
			};
		});
}

// One careers page a line: the company, then its address.
function readJobBoards(value) {
	return String(value ?? "")
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line) => {
			const at = line.indexOf("https://");
			return at < 0 ? { company: line, url: line } : { company: line.slice(0, at).replace(/[\s,|]+$/, ""), url: line.slice(at).trim() };
		});
}

// A field left empty keeps the briefing's hours.
const readHours = (value) => (value === undefined || value === null || String(value).trim() === "" ? undefined : Number(value));

// The form's values as the actions take them: whole numbers, examples with an address, the steps that have a key.
function readBriefing(values) {
	const examples = (Array.isArray(values?.examples) ? values.examples : [])
		.filter((example) => String(example?.url ?? "").trim())
		.map((example) => ({ url: String(example.url).trim(), note: String(example.note ?? "") }));
	const steps = Object.fromEntries(
		STEPS.map((step) => {
			const chosen = values?.steps?.[step];
			return [step, chosen?.keyId ? { keyId: String(chosen.keyId), model: String(chosen.model ?? "") } : null];
		})
	);
	return {
		name: String(values?.name ?? ""),
		status: values?.active === true ? "active" : "paused",
		brief: { topic: String(values?.topic ?? ""), audience: String(values?.audience ?? ""), useful: String(values?.useful ?? ""), examples },
		trustedOutlets: readHosts(values?.trustedOutlets),
		blockedHosts: readHosts(values?.blockedHosts),
		discovery: {
			searchKeyId: values?.searchKeyId ? String(values.searchKeyId) : null,
			candidateFeedKeyId: values?.candidateFeedKeyId ? String(values.candidateFeedKeyId) : null,
			jobBoards: readJobBoards(values?.jobBoards),
			lookbackHours: readHours(values?.lookbackHours),
			mondayLookbackHours: readHours(values?.mondayLookbackHours),
		},
		schedule: { days: (Array.isArray(values?.days) ? values.days : []).map(Number), time: String(values?.time ?? ""), timeZone: String(values?.timeZone ?? "UTC") },
		styleGuide: String(values?.styleGuide ?? ""),
		languages: (Array.isArray(values?.languages) ? values.languages : ["en"]).map(String),
		stories: { minFull: Number(values?.minFull), maxFull: Number(values?.maxFull), briefItems: Number(values?.briefItems) },
		sections: readSections(values?.sections),
		minScore: Number(values?.minScore),
		budgetUsd: Number(values?.budgetUsd),
		steps,
		publishTo: values?.publishTo === "web" ? "web" : "both",
		testEmail: String(values?.testEmail ?? "").trim() || null,
	};
}

export async function createBriefing(newsletterId, values) {
	const { output, failure } = await runDashboardAction("create_briefing", { newsletter: String(newsletterId ?? ""), ...readBriefing(values) });
	if (failure) return toFormError(failure);
	refresh();
	return { ok: true, id: output.id };
}

export async function updateBriefing(id, values) {
	const { failure } = await runDashboardAction("update_briefing", { id: String(id ?? ""), ...readBriefing(values) });
	if (failure) return toFormError(failure);
	refresh(id);
	return { ok: true };
}

// Sending by itself, on or off. Only the dashboard can turn it on, and only with the owner's confirmation (set_briefing_auto_send).
export async function setBriefingAutoSend(id, { enabled, confirm = false, dailyCap } = {}) {
	const { failure } = await runDashboardAction("set_briefing_auto_send", {
		id: String(id ?? ""),
		enabled: enabled === true,
		...(enabled === true && { confirm: confirm === true, ...(dailyCap && { dailyCap: Number(dailyCap) }) }),
	});
	if (failure) return toFormError(failure);
	refresh(id);
	return { ok: true };
}

export async function deleteBriefing(id) {
	const { failure } = await runDashboardAction("delete_briefing", { id: String(id ?? "") });
	if (failure) return toFormError(failure);
	refresh(id);
	return { ok: true };
}

export async function runBriefingNow(id) {
	const { failure } = await runDashboardAction("run_briefing", { id: String(id ?? "") });
	if (failure) return toFormError(failure);
	refresh(id);
	return { ok: true };
}

// Keep or drop on one story of a run, from the run's page.
export async function rateBriefingStory(briefingId, runId, storyKey, verdict) {
	const { output, failure } = await runDashboardAction("rate_briefing_story", { id: String(runId ?? ""), storyKey: String(storyKey ?? ""), verdict: verdict === "drop" ? "drop" : "keep" });
	if (failure) return toFormError(failure);
	revalidatePath(`/briefings/${briefingId}/runs/${runId}`);
	return { ok: true, verdict: output.verdict };
}
