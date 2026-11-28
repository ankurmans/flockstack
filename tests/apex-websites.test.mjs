import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { NextRequest } from "next/server";
import { activate, anonymous, as, callApi, catchRedirect, form, signIn, startTestApp, withEnv } from "./helpers/app.mjs";
import { calls as cloudflareCalls, cloudflareError, failNext, findHostname, listRoutes, setHostnameStatus } from "./stubs/cloudflare-api.mjs";
import { txts } from "./stubs/dns-check.mjs";
import { calls as sesCalls, verifyIdentity } from "./stubs/ses.mjs";

const ZONE = "apex-test-zone";
const TARGET = "sites.flockstack.io";
const APEX = "example.com";
const WWW = `www.${APEX}`;
const SLUG = "search-led-gtm";
let app;
let m;

before(async () => {
	app = await startTestApp({ CLOUDFLARE_API_TOKEN: "test-token", CLOUDFLARE_SAAS_ZONE_ID: ZONE, ARCHIVE_CNAME_TARGET: TARGET });
	m = {
		dashboard: await import("../app/(app)/domains/actions.js"),
		newsletters: await import("../app/(app)/newsletters/actions.js"),
		apiKeys: await import("../app/(app)/api-keys/actions.js"),
		proxy: (await import("../proxy.js")).proxy,
		unsubscribe: await import("../app/api/unsubscribe/route.js"),
		confirm: await import("../app/confirm/actions.js"),
		click: await import("../app/c/[token]/route.js"),
		open: await import("../app/o/[token]/route.js"),
		home: await import("../app/archive/[slug]/page.js"),
		feed: await import("../app/archive/[slug]/feed/route.js"),
		sitemap: await import("../app/archive/[slug]/sitemap/route.js"),
		urls: await import("../lib/archive-hosts.js"),
		sending: await import("../lib/sending-rules.js"),
		confirmation: await import("../lib/confirmation.js"),
		unsubscribeLinks: await import("../lib/unsubscribe.js"),
		tracking: await import("../lib/tracking.js"),
		Campaign: (await import("../models/Campaign.js")).default,
		Contact: (await import("../models/Contact.js")).default,
		Domain: (await import("../models/Domain.js")).default,
		Newsletter: (await import("../models/Newsletter.js")).default,
	};
});
after(() => app?.stop());

async function customer(email) {
	const user = await signIn(email);
	await activate(user);
	const { key } = await as(user, () => m.apiKeys.createApiKey(null, form({ name: "Domain manager", level: "full" })));
	return { ...user, key };
}

function request(host, path, method = "GET", options = {}) {
	return new NextRequest(`https://${host}${path}`, { method, headers: { host, ...options.headers }, body: options.body });
}

function projectMail(domain) {
	const { _id, domain: name, mailFromDomain, provider, providerDomainId, verified, verifiedAt, dkimStatus, mailFromStatus, dmarc, records } = domain;
	return { _id, name, mailFromDomain, provider, providerDomainId, verified, verifiedAt, dkimStatus, mailFromStatus, dmarc, records };
}

test("Search-Led GTM moves www to the bare domain, keeps signed email actions and rolls back without touching SES", async () => {
	const user = await customer("apex-owner@example.com");
	const add = await callApi("POST", "/api/v1/domains", { key: user.key, body: { domain: APEX, archiveHost: WWW } });
	assert.equal(add.status, 201);
	const id = add.body.id;
	const api = (body) => callApi("POST", `/api/v1/domains/${id}/apex`, { key: user.key, body });
	const storedDomain = () => m.Domain.findOne({ accountId: user.accountId, _id: id }).lean();
	const newsletter = () => m.Newsletter.findOne({ accountId: user.accountId, slug: SLUG }).lean();

	verifyIdentity(APEX);
	txts.set(`_dmarc.${APEX}`, [["v=DMARC1; p=reject"]]);
	setHostnameStatus(ZONE, WWW, { status: "active", sslStatus: "active" });
	await as(user, () => m.dashboard.checkDomainAction(id));
	await as(user, () => catchRedirect(m.newsletters.saveNewsletter(null, form({
		name: "Search-Led GTM", slug: SLUG, fromEmail: `hello@${APEX}`, postalAddress: "1 Test Street", archiveEnabled: "on",
	}))));
	const initial = await newsletter();
	assert.equal(initial.archiveHost, WWW);
	const sender = projectMail(await storedDomain());
	const mailCalls = sesCalls.length;

	const campaign = await m.Campaign.create({
		accountId: user.accountId, newsletterId: initial._id, subject: "An issue", body: "<p>An issue</p>",
		status: "sent", archiveListed: true, archiveSlug: "an-issue", sentAt: new Date(),
	});
	const confirmed = await m.Contact.create({ accountId: user.accountId, newsletterId: initial._id, email: "confirm@example.com", status: "pending" });
	const recipient = await m.Contact.create({ accountId: user.accountId, newsletterId: initial._id, email: "unsub@example.com", status: "active" });
	const oldBase = m.urls.getLinkBaseUrl(initial);
	const oldConfirm = new URL(m.confirmation.getConfirmUrl({ contactId: confirmed._id, newsletterId: initial._id }, oldBase));
	const oldUnsubscribe = new URL(`${oldBase}/api/unsubscribe?token=${m.unsubscribeLinks.createUnsubscribeToken({ contactId: recipient._id, newsletterId: initial._id })}`);
	const oldOpen = new URL(m.tracking.getOpenUrl(oldBase, recipient._id));
	const oldClick = new URL(m.tracking.getClickUrl(oldBase, recipient._id, "https://example.org/read"));

	const staged = await as(user, () => m.dashboard.changeApexWebsiteAction({ id, operation: "prepare", redirectWww: true }));
	assert.equal(staged.website.state, "pending_validation");
	assert.equal(staged.website.canonicalHost, WWW);
	assert.equal((await newsletter()).archiveHost, WWW);
	assert.equal(findHostname(ZONE, APEX).ssl.method, "txt");
	setHostnameStatus(ZONE, APEX, { validationRecords: [{ txt_name: `_acme-challenge.${APEX}`, txt_value: "apex-dcv" }] });
	await api({ operation: "check" });
	const list = await callApi("GET", "/api/v1/domains", { key: user.key });
	const apexSetup = list.body.domains[0].setup.find(({ key }) => key === "apex-website");
	assert.deepEqual(apexSetup.records.map(({ type, host, value }) => [type, host, value]), [
		["CNAME", "@", TARGET], ["TXT", "_cf-custom-hostname", `verify-${findHostname(ZONE, APEX).id}`], ["TXT", "_acme-challenge", "apex-dcv"],
	]);
	assert.match(apexSetup.description, /ALIAS\/ANAME/);
	assert.match(apexSetup.description, /Apex Proxying/);
	assert.equal((await m.proxy(request(WWW, "/p/an-issue"))).headers.get("location"), null);

	setHostnameStatus(ZONE, APEX, { status: "active", sslStatus: "pending_issuance" });
	assert.equal((await api({ operation: "check" })).body.apexWebsite.state, "pending_certificate");
	assert.equal((await api({ operation: "activate", proof: "bad" })).status, 409);
	assert.equal((await newsletter()).archiveHost, WWW);
	assert.equal((await m.proxy(request(APEX, "/?flockstack-website-check=1", "HEAD"))).headers.get("x-flockstack-website-proof"), null);
	setHostnameStatus(ZONE, APEX, { sslStatus: "active" });
	failNext({ name: "getCustomHostname", error: cloudflareError(503, 1000, "Unavailable") });
	assert.equal((await api({ operation: "check" })).body.apexWebsite.state, "unavailable");
	assert.equal((await api({ operation: "check" })).body.apexWebsite.state, "active");
	assert.equal((await newsletter()).archiveHost, WWW);
	assert.equal(listRoutes(ZONE).filter(({ pattern }) => pattern === `${APEX}/*`).length, 1);

	async function proof(host) {
		const response = await m.proxy(request(host, "/?flockstack-website-check=1", "HEAD"));
		assert.equal(response.headers.get("access-control-allow-origin"), "*");
		assert.match(response.headers.get("x-middleware-rewrite"), new RegExp(`/archive/${SLUG}\\?`));
		return response.headers.get("x-flockstack-website-proof");
	}
	const apexProof = await proof(APEX);
	const wwwProof = await proof(WWW);
	assert.equal((await api({ operation: "activate", proof: wwwProof })).status, 409, "a proof is bound to its host");
	assert.equal((await api({ operation: "activate", proof: apexProof, redirectWww: true })).status, 409, "www needs its own proof");
	const withoutRedirect = await api({ operation: "activate", proof: apexProof });
	assert.equal(withoutRedirect.body.archiveHost, APEX);
	assert.equal(withoutRedirect.body.apexWebsite.redirectWww, false);
	assert.match((await m.proxy(request(WWW, "/p/an-issue"))).headers.get("x-middleware-rewrite"), /\/archive\/search-led-gtm\/p\/an-issue$/);
	const cutover = await api({ operation: "activate", proof: apexProof, redirectWww: true, wwwProof });
	assert.equal(cutover.status, 200, JSON.stringify(cutover.body));
	assert.equal(cutover.body.archiveHost, APEX);
	assert.equal(cutover.body.apexWebsite.redirectWww, true);
	assert.equal(cutover.body.setup.find(({ key }) => key === "archive").title, "Previous website address");

	const current = await newsletter();
	assert.equal(current.fromEmail, `hello@${APEX}`);
	assert.deepEqual(projectMail(await storedDomain()), sender);
	assert.equal(sesCalls.length, mailCalls, "the website operations never call SES");
	assert.equal(await m.Contact.countDocuments({ accountId: user.accountId }), 2);
	assert.equal(m.urls.getLinkBaseUrl(current), `https://${APEX}`);
	assert.equal(m.sending.getIssueWebUrl({ campaign, newsletter: current }), `https://${APEX}/p/an-issue`);
	const ctx = { params: Promise.resolve({ slug: SLUG }) };
	assert.equal((await m.home.generateMetadata(ctx)).alternates.canonical, `https://${APEX}/`);
	assert.match(await (await m.feed.GET(request(APEX, "/feed.xml"), ctx)).text(), /https:\/\/example\.com\/p\/an-issue/);
	assert.match(await (await m.sitemap.GET(request(APEX, "/sitemap.xml"), ctx)).text(), /https:\/\/example\.com\/p\/an-issue/);
	const recipientEmail = m.sending.buildRecipientEmail({
		campaign, newsletter: current, contact: recipient, messageId: recipient._id, sender: { identity: APEX },
	});
	assert.match(JSON.stringify(recipientEmail), /https:\/\/example\.com\/api\/unsubscribe/);
	assert.match(JSON.stringify(recipientEmail), /https:\/\/example\.com\/o\//);
	assert.equal(new URL(m.confirmation.getConfirmUrl({ contactId: confirmed._id, newsletterId: initial._id }, m.urls.getLinkBaseUrl(current))).hostname, APEX);

	const redirect = await m.proxy(request(WWW, "/p/an-issue?ref=a%2Fb&ref=2"));
	assert.equal(redirect.status, 308);
	assert.equal(redirect.headers.get("location"), `https://${APEX}/p/an-issue?ref=a%2Fb&ref=2`);
	assert.equal((await m.proxy(request(APEX, "/p/an-issue"))).headers.get("location"), null);
	for (const [url, method] of [[oldConfirm, "GET"], [oldUnsubscribe, "POST"], [oldOpen, "GET"], [oldClick, "GET"]]) {
		assert.equal((await m.proxy(request(url.host, url.pathname + url.search, method))).headers.get("x-middleware-next"), "1");
	}
	assert.equal((await anonymous(() => m.confirm.confirmSubscription(oldConfirm.searchParams.get("token")))).ok, true);
	assert.equal((await m.unsubscribe.POST(request(WWW, oldUnsubscribe.pathname + oldUnsubscribe.search, "POST"))).status, 200);
	assert.equal((await m.Contact.findOne({ accountId: user.accountId, _id: recipient._id }).lean()).status, "unsubscribed");
	assert.equal((await m.click.HEAD(request(WWW, oldClick.pathname, "HEAD"), { params: { token: oldClick.pathname.split("/").pop() } })).headers.get("location"), "https://example.org/read");
	assert.equal((await m.open.GET(request(WWW, oldOpen.pathname), { params: { token: oldOpen.pathname.split("/").pop() } })).headers.get("content-type"), "image/gif");

	const rollback = await withEnv({ CLOUDFLARE_SAAS_ZONE_ID: "" },
		() => as(user, () => m.dashboard.changeApexWebsiteAction({ id, operation: "rollback" })));
	assert.equal(rollback.website.canonicalHost, WWW);
	assert.equal((await m.proxy(request(WWW, "/p/an-issue"))).headers.get("location"), null);
	assert.match((await m.proxy(request(APEX, "/p/an-issue"))).headers.get("x-middleware-rewrite"), /\/archive\/search-led-gtm\/p\/an-issue$/);
	assert.ok(findHostname(ZONE, APEX));
	assert.ok(findHostname(ZONE, WWW));
	assert.deepEqual(projectMail(await storedDomain()), sender);
});

test("new bare-domain setup uses the regional target, reserves one owner and leaves unsupported DNS a subdomain option", async () => {
	const user = await customer("new-apex@example.com");
	const other = await customer("other-apex@example.com");
	const add = await withEnv({ ARCHIVE_CNAME_TARGET: "sites-eu.flockstack.io", FLOCKSTACK_REGION: "eu" }, () =>
		callApi("POST", "/api/v1/domains", { key: user.key, body: { domain: "example.co.uk", archiveHost: "example.co.uk", redirectWww: true } })
	);
	assert.equal(add.status, 201, JSON.stringify(add.body));
	const websiteSteps = add.body.setup.filter(({ key }) => key.startsWith("apex-"));
	assert.deepEqual(websiteSteps.map(({ records: [record] }) => [record.host, record.value]), [["@", "sites-eu.flockstack.io"], ["www", "sites-eu.flockstack.io"]]);
	assert.equal(listRoutes(ZONE).find(({ pattern }) => pattern === "example.co.uk/*").script, "flockstack-eu");
	assert.equal((await callApi("POST", "/api/v1/domains", { key: other.key, body: { domain: "example.co.uk", archiveHost: "example.co.uk" } })).status, 409);
	assert.equal((await callApi("POST", `/api/v1/domains/${add.body.id}/apex`, { key: other.key, body: { operation: "prepare" } })).status, 404);
	assert.equal((await callApi("POST", `/api/v1/domains/${add.body.id}/apex`, { key: user.key, body: { operation: "check" } })).body.apexWebsite.state, "conflict");
	assert.equal(cloudflareCalls.filter(({ name, args }) => name === "createCustomHostname" && args.hostname === "example.co.uk").length, 1);

	await withEnv({ CLOUDFLARE_SAAS_ZONE_ID: "" }, async () => {
		const refused = await callApi("POST", "/api/v1/domains", { key: user.key, body: { domain: "dns-only.example.com", archiveHost: "dns-only.example.com" } });
		assert.equal(refused.status, 400);
		const unsupported = await callApi("POST", "/api/v1/domains", { key: user.key, body: { domain: "example.net", archiveHost: "example.net" } });
		assert.equal(unsupported.status, 400);
		assert.match(JSON.stringify(unsupported.body), /Choose a subdomain/);
		const fallback = await callApi("POST", "/api/v1/domains", { key: user.key, body: { domain: "example.org" } });
		assert.equal(fallback.body.archiveHost, "news.example.org");
	});
	const viaDashboard = await as(user, () => m.dashboard.addDomainAction(null, form({ domain: "example.net", archiveHost: "example.net" })));
	assert.deepEqual(viaDashboard, { ok: true, domain: "example.net" });
	assert.ok(findHostname(ZONE, "example.net"));
	assert.equal(findHostname(ZONE, "www.example.net"), null, "www is optional");
	const fresh = await m.Domain.findOne({ accountId: user.accountId, domain: "example.net" }).lean();
	verifyIdentity("example.net");
	await as(user, () => m.dashboard.checkDomainAction(String(fresh._id)));
	await as(user, () => catchRedirect(m.newsletters.saveNewsletter(null, form({
		name: "New website", slug: "new-website", fromEmail: "hello@example.net", postalAddress: "1 Test Street", archiveEnabled: "on",
	}))));
	setHostnameStatus(ZONE, "example.net", { status: "active", sslStatus: "active" });
	const setWebsite = (input) => as(user, () => m.dashboard.changeApexWebsiteAction({ id: String(fresh._id), ...input }));
	await setWebsite({ operation: "check" });
	const response = await m.proxy(request("example.net", "/?flockstack-website-check=1", "HEAD"));
	const activated = await setWebsite({ operation: "activate", proof: response.headers.get("x-flockstack-website-proof") });
	assert.equal(activated.website.canonicalHost, "example.net");
	const restored = await setWebsite({ operation: "rollback" });
	assert.equal(restored.website.canonicalHost, null);
	const newsletter = await m.Newsletter.findOne({ accountId: user.accountId, slug: "new-website" }).lean();
	assert.equal(m.urls.getLinkBaseUrl(newsletter), "https://new-website.flockstackmail.com");
	assert.ok(findHostname(ZONE, "example.net"), "the apex stays routable after rollback");
});
