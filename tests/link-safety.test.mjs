import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { as, startTestApp } from "./helpers/app.mjs";
import { QSTASH_KEYS, act, createDraft, loadSendingModules, setupSender } from "./helpers/sending.mjs";
import { requests, resetWebRisk, setListedUris, setWebRiskConfigured, setWebRiskFailure } from "./stubs/web-risk.mjs";

// Links Google lists for phishing or malware stop a send before anything goes out, and tell the admins.
let app;
let m;

before(async () => {
	app = await startTestApp(QSTASH_KEYS);
	m = {
		...(await loadSendingModules()),
		linkSafety: await import("../lib/link-safety.js"),
		Alert: (await import("../models/Alert.js")).default,
	};
});

after(() => app?.stop());
beforeEach(() => resetWebRisk());

const PHISHING = "https://login-bank.example.net/verify";
const unsafeAlerts = (user) => m.Alert.find({ accountId: null, key: `unsafe-link:${user.accountId}` }).lean();

describe("the rules", () => {
	test("say which links are listed and why, and let a send go when Google can't answer", async () => {
		setListedUris({ [PHISHING]: ["SOCIAL_ENGINEERING"], "https://files.example.net/x.exe": ["MALWARE", "UNWANTED_SOFTWARE"] });
		const found = await m.linkSafety.findUnsafeLinks(["https://example.com/", PHISHING, "https://files.example.net/x.exe"]);
		assert.deepEqual(found.unsafe.map(({ url }) => url), [PHISHING, "https://files.example.net/x.exe"]);
		assert.equal(
			m.linkSafety.getLinkSafetyProblem(found),
			`Google lists 2 links in this issue as unsafe: ${PHISHING} (phishing), https://files.example.net/x.exe (malware, unwanted software). Remove them to send the issue.`
		);

		setWebRiskFailure(new Error("Web Risk answered 503"));
		const down = await m.linkSafety.findUnsafeLinks([PHISHING]);
		assert.deepEqual(down, { unsafe: [], unchecked: 1, tooMany: false });
		assert.equal(m.linkSafety.getLinkSafetyProblem(down), null);
	});

	test("check nothing without a key, and refuse an issue with more links than they check", async () => {
		setWebRiskConfigured(false);
		assert.deepEqual(await m.linkSafety.findUnsafeLinks([PHISHING]), { unsafe: [], unchecked: 0, tooMany: false });
		assert.equal(requests.length, 0);
		setWebRiskConfigured(true);
		const many = Array.from({ length: m.linkSafety.LINK_SAFETY.maxLinks + 1 }, (_, index) => `https://example.com/${index}`);
		const found = await m.linkSafety.findUnsafeLinks(many);
		assert.equal(found.tooMany, true);
		assert.match(m.linkSafety.getLinkSafetyProblem(found), /more than 150 links/);
		assert.equal(requests.length, 0);
	});

	test("read the links of markdown and HTML alike", () => {
		assert.deepEqual(m.linkSafety.getContentLinks({ format: "markdown", markdown: `Read [this](${PHISHING}).` }), [PHISHING]);
		assert.deepEqual(m.linkSafety.getContentLinks({ format: "rich", html: `<p><a href="${PHISHING}">x</a></p>` }), [PHISHING]);
	});
});

describe("a send", () => {
	test("with a listed link is refused before anything goes out, and the admins hear of it", async () => {
		const user = await setupSender(m, "unsafe-send@example.com", { contacts: 3 });
		const id = await createDraft(m, user, { subject: "Your account", body: `<p><a href="${PHISHING}">Verify your account</a></p>` });
		setListedUris({ [PHISHING]: ["SOCIAL_ENGINEERING"] });

		await assert.rejects(() => act(m, user, "send_campaign", { id }), (error) => {
			assert.match(error.message, /Google lists a link in this issue as unsafe/);
			return true;
		});
		const campaign = await m.Campaign.findOne({ accountId: user.accountId, _id: id }).lean();
		assert.equal(campaign.status, "draft");
		assert.equal(await m.Message.countDocuments({ accountId: user.accountId, campaignId: id }), 0);
		const [alert] = await unsafeAlerts(user);
		assert.ok(alert, "the admins are alerted");
	});

	test("with safe links goes out, after one lookup per link", async () => {
		const user = await setupSender(m, "safe-send@example.com", { contacts: 3 });
		const id = await createDraft(m, user, { subject: "Notes", body: '<p><a href="https://example.com/a">a</a> <a href="https://example.com/b">b</a></p>' });
		await act(m, user, "send_campaign", { id });
		assert.equal((await m.Campaign.findOne({ accountId: user.accountId, _id: id }).lean()).status, "sending");
		assert.deepEqual(requests.sort(), ["https://example.com/a", "https://example.com/b"]);
		assert.equal((await unsafeAlerts(user)).length, 0);
	});
});

describe("an automation", () => {
	test("whose email links to a listed address doesn't activate", async () => {
		const user = await setupSender(m, "unsafe-automation@example.com", { contacts: 1 });
		const created = await act(m, user, "create_automation", {
			name: "Welcome",
			trigger: { type: "subscribed" },
			steps: [{ type: "email", subject: "Welcome", content: `Claim your gift: [here](${PHISHING})` }],
		});
		setListedUris({ [PHISHING]: ["SOCIAL_ENGINEERING"] });
		await assert.rejects(() => act(m, user, "activate_automation", { id: created.id }), /unsafe/);
		assert.equal((await unsafeAlerts(user)).length, 1);

		setListedUris({});
		const activated = await act(m, user, "activate_automation", { id: created.id });
		assert.equal(activated.status, "active");
	});
});
