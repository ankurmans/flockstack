import "server-only";
import { verifyWebsiteProof } from "@/lib/apex-website-proof";
import { getArchiveSite, revalidateArchive } from "@/lib/archive-data";
import { getArchiveCnameTarget, getTrustedArchiveHosts } from "@/lib/config";
import { APEX_HOSTNAME_SSL, getCustomHostnameConfig, removeCustomHostname, setUpCustomHostname } from "@/lib/custom-hostnames";
import { connectDb } from "@/lib/db";
import { getDmarcHosts, getDmarcStatus } from "@/lib/dmarc-rules";
import { readCnames, readTxt } from "@/lib/dns-check";
import { getEmailProvider, getProvider } from "@/lib/email-provider";
import { getArchiveHostProblem, getDomainProblem, getEmailDomain, normalizeDomainInput, normalizeHostInput } from "@/lib/sender-rules";
import { isBareDomain } from "@/lib/root-domain";
import { isObjectIdString } from "@/lib/validation";
import Campaign from "@/models/Campaign";
import Domain from "@/models/Domain";
import Newsletter from "@/models/Newsletter";

// Campaigns that would break halfway if their from domain went away.
const ACTIVE_CAMPAIGN_STATUSES = ["sending", "scheduled", "held", "paused"];
const READ_EVERY_MS = 60_000;

// The code is one of lib/actions/errors.js, for the API and MCP.
function domainError(message, code = "validation_failed") {
	return Object.assign(new Error(message), { isUserError: true, code });
}

async function findDomain(account, domainId) {
	const domain = isObjectIdString(String(domainId)) ? await Domain.findOne({ accountId: account._id, _id: domainId }).lean() : null;
	if (!domain) throw domainError("Domain not found", "not_found");
	return domain;
}

// The first newsletter using a sending domain gets its website. The canonical and alias fields are written together.
const HOST_FIELDS = ["archiveHost", "archiveApex", "archiveSubdomain", "archiveWww", "archiveRedirectWww"];

export async function syncArchiveHosts(accountId) {
	const [domains, newsletters] = await Promise.all([
		Domain.find({ accountId, $or: [{ archiveHostVerified: true }, { apexWebsite: { $exists: true } }] }).select("domain archiveHost archiveHostVerified apexWebsite").lean(),
		Newsletter.find({ accountId }).sort({ createdAt: 1, _id: 1 }).select(`fromEmail mount ${HOST_FIELDS.join(" ")}`).lean(),
	]);
	const taken = new Set();
	let isChanged = false;
	for (const newsletter of newsletters) {
		const sender = getEmailDomain(newsletter.fromEmail);
		const domain = !newsletter.mount?.url && !taken.has(sender) && domains.find(({ domain }) => domain === sender);
		const next = {};
		if (domain) {
			taken.add(sender);
			const website = domain.apexWebsite;
			const old = domain.archiveHost;
			const oldIsServing = newsletter.archiveSubdomain === old || newsletter.archiveHost === old;
			const subdomain = old && (domain.archiveHostVerified || (website && oldIsServing)) ? old : undefined;
			const apex = website?.routable ? domain.domain : undefined;
			const www = `www.${domain.domain}`;
			const wwwReady = website?.wwwRoutable || subdomain === www;
			const apexIsPrimary = apex && newsletter.archiveHost === apex;
			next.archiveHost = apexIsPrimary ? apex : subdomain;
			if (website) {
				next.archiveSubdomain = subdomain;
				next.archiveApex = apex;
				next.archiveWww = wwwReady ? www : undefined;
				next.archiveRedirectWww = apexIsPrimary && wwwReady && newsletter.archiveRedirectWww ? true : undefined;
			}
		}
		const fields = HOST_FIELDS.filter((key) => newsletter[key] !== next[key]);
		if (!fields.length) continue;
		const $set = {};
		const $unset = {};
		for (const key of fields) {
			if (next[key] === undefined) $unset[key] = 1;
			else $set[key] = next[key];
		}
		const result = await Newsletter.updateOne(
			{ accountId, _id: newsletter._id, fromEmail: newsletter.fromEmail, "mount.url": newsletter.mount?.url ?? { $exists: false }, ...websiteSnapshot(newsletter) },
			{ ...(Object.keys($set).length && { $set }), ...(Object.keys($unset).length && { $unset }) }
		);
		isChanged ||= Boolean(result.modifiedCount);
	}
	if (isChanged) revalidateArchive();
}

function websiteSnapshot(newsletter) {
	return Object.fromEntries(HOST_FIELDS.map((key) => [key, newsletter[key] ?? { $exists: false }]));
}

// A domain added at another provider, before EMAIL_PROVIDER changed, is added again at this one: it gets new
// DNS records, and sends once they're in.
async function moveToProvider({ account, domain, provider }) {
	if ((domain.provider ?? "ses") === provider.id) return domain;
	const { providerDomainId } = await provider.addDomain({ account, domain: domain.domain });
	const set = {
		provider: provider.id,
		mailFromDomain: provider.getMailFromDomain(domain.domain),
		verified: false,
		dkimStatus: "PENDING",
		mailFromStatus: "PENDING",
		records: [],
		...(providerDomainId && { providerDomainId }),
	};
	await Domain.updateOne(
		{ accountId: account._id, _id: domain._id },
		{ $set: set, ...(!providerDomainId && { $unset: { providerDomainId: 1 } }) }
	);
	return { ...domain, ...set, providerDomainId: providerDomainId ?? undefined };
}

function toProviderFields(status) {
	if (status.missing) return { verified: false, dkimStatus: "NOT_STARTED", mailFromStatus: "NOT_STARTED" };
	return {
		verified: status.verified,
		dkimStatus: status.dkimStatus,
		mailFromStatus: status.mailFromStatus ?? "PENDING",
		records: status.records,
	};
}

// A failed lookup says nothing, so the last answer stays (null).
async function findDmarc(domain) {
	for (const host of getDmarcHosts(domain)) {
		const records = await readTxt(`_dmarc.${host}`);
		if (!records) return null;
		const status = getDmarcStatus(records);
		if (status) return { status, host };
	}
	return { status: "missing" };
}

// The domain at the email provider and its DMARC record, as the fields to save. verify asks the provider to look at
// DNS now; a provider with a verification budget may answer with what it found a moment ago (unchanged).
async function readStatus({ account, domain, provider, verify }) {
	const [status, dmarc] = await Promise.all([provider.readDomain({ account, domain, verify }), findDmarc(domain.domain)]);
	if (status.error) throw Object.assign(new Error(`${provider.name} didn't answer: ${status.error}`), { code: "unavailable" });
	return { isUnchanged: Boolean(status.unchanged), set: { ...(dmarc && { dmarc }), ...(!status.unchanged && toProviderFields(status)) } };
}

async function saveStatus({ account, domain, set }) {
	if (set.verified && !domain.verifiedAt) set.verifiedAt = new Date();
	await Domain.updateOne({ accountId: account._id, _id: domain._id }, { $set: set });
	return { ...domain, ...set };
}

function isTrustedHost(domain) {
	return getTrustedArchiveHosts().includes(domain.archiveHost);
}

// On FlockStack Cloud on Cloudflare, the archive subdomain is ready once Cloudflare serves it with its own certificate.
// Elsewhere, once its CNAME points at ARCHIVE_CNAME_TARGET. Cloudflare not answering leaves it as it was.
async function readArchiveHost(domain) {
	if (!domain.archiveHost) return { archiveHostVerified: false };
	if (isTrustedHost(domain)) return { archiveHostVerified: true };
	const config = getCustomHostnameConfig();
	if (!config) {
		const target = getArchiveCnameTarget();
		const cnames = await readCnames(domain.archiveHost);
		return { archiveHostVerified: Boolean(target) && cnames.includes(target) };
	}
	try {
		const customHostname = await setUpCustomHostname(domain, config);
		return { archiveHostVerified: customHostname.state === "active", customHostname };
	} catch (error) {
		console.error(`[domains] ${domain.archiveHost} not checked at Cloudflare: ${error.message}`);
		const customHostname = { ...domain.customHostname, state: domain.archiveHostVerified ? "active" : "unavailable" };
		return { archiveHostVerified: Boolean(domain.archiveHostVerified), customHostname };
	}
}

// The archive subdomain's custom hostname and route at Cloudflare, before the domain goes. A failure throws, so the
// domain stays and removing it again tries again.
async function releaseArchiveHost(domain, options) {
	if (!domain.archiveHost || isTrustedHost(domain)) return;
	const config = getCustomHostnameConfig();
	if (config) {
		await removeCustomHostname(domain, config, options).catch((error) => {
			throw Object.assign(new Error(`Cloudflare didn't remove ${domain.archiveHost}: ${error.message}`), { code: "unavailable" });
		});
	} else if (domain.customHostname?.id) {
		console.warn(`[domains] ${domain.archiveHost} stays at Cloudflare: custom hostnames aren't set up on this server any longer`);
	}
}

function apexConfig(domain) {
	const config = getCustomHostnameConfig();
	if (!isBareDomain(domain)) throw domainError("Enter a bare domain like example.com");
	if (!config || getTrustedArchiveHosts().some((host) => host === domain || host === `www.${domain}`)) {
		throw domainError("Bare-domain setup needs Cloudflare for SaaS custom hostnames on this server. Choose a subdomain or ask your administrator.");
	}
	return config;
}

async function assertApexClaim(domain, domainId) {
	const conflict = await Domain.exists({
		archiveHost: { $in: [domain, `www.${domain}`] },
		...(domainId && { _id: { $ne: domainId } }),
	}).setOptions({ crossAccount: true });
	if (conflict) throw domainError("The bare domain or its www address is already connected to another domain.", "conflict");
}

async function readApexHostname(host, stored, config, ssl) {
	try {
		return await setUpCustomHostname({ archiveHost: host, customHostname: stored }, config, ssl);
	} catch (error) {
		console.warn(`[domains] Could not check the website at ${host}: ${error.message}`);
		return { ...stored, state: "unavailable" };
	}
}

async function checkApexWebsite(account, domain) {
	const config = apexConfig(domain.domain);
	const website = domain.apexWebsite;
	const www = `www.${domain.domain}`;
	const [apex, wwwState] = await Promise.all([
		readApexHostname(domain.domain, website.customHostname, config, APEX_HOSTNAME_SSL),
		website.wwwRequested && readApexHostname(www, www === domain.archiveHost ? domain.customHostname : website.wwwCustomHostname, config),
	]);
	const set = { "apexWebsite.customHostname": apex };
	if (apex.state === "active") set["apexWebsite.routable"] = true;
	if (wwwState) {
		if (www === domain.archiveHost) {
			set.customHostname = wwwState;
			if (wwwState.state === "active") set.archiveHostVerified = true;
		} else {
			set["apexWebsite.wwwCustomHostname"] = wwwState;
		}
		if (wwwState.state === "active") set["apexWebsite.wwwRoutable"] = true;
	}
	await Domain.updateOne({ accountId: account._id, _id: domain._id }, { $set: set });
	await syncArchiveHosts(account._id);
	return findDomain(account, domain._id);
}

export async function getApexNewsletter(domain) {
	if (!domain.apexWebsite) return null;
	return Newsletter.findOne({ accountId: domain.accountId, archiveApex: domain.domain })
		.select(`slug fromEmail mount ${HOST_FIELDS.join(" ")}`).lean();
}

export async function changeApexWebsite({ account, id, operation, redirectWww, proof, wwwProof }) {
	await connectDb();
	let domain = await findDomain(account, id);
	const www = `www.${domain.domain}`;
	if (operation === "prepare") {
		apexConfig(domain.domain);
		await assertApexClaim(domain.domain, domain._id);
		await Domain.updateOne({ accountId: account._id, _id: domain._id }, { $set: { "apexWebsite.wwwRequested": Boolean(redirectWww) } });
		domain = await findDomain(account, id);
	}
	if (!domain.apexWebsite) throw domainError("Prepare the bare domain first.");
	if (operation === "prepare" || operation === "check") return checkApexWebsite(account, domain);
	if (operation === "activate") domain = await checkApexWebsite(account, domain);
	const newsletter = await getApexNewsletter(domain);
	if (!newsletter) throw domainError("Connect an enabled newsletter to this sending domain and check the bare domain first.", "conflict");

	const activate = operation === "activate";
	if (activate) {
		const website = domain.apexWebsite;
		if (newsletter.mount?.url || website.customHostname?.state !== "active" || !verifyWebsiteProof(proof, domain.domain, newsletter.slug) || !(await getArchiveSite(newsletter.slug))) {
			throw domainError("The bare domain needs active ownership and TLS, and a successful HTTPS website check.", "conflict");
		}
		const wwwState = www === domain.archiveHost ? domain.customHostname : website.wwwCustomHostname;
		if (redirectWww && (!website.wwwRequested || wwwState?.state !== "active" || !verifyWebsiteProof(wwwProof, www, newsletter.slug))) {
			throw domainError("Check the www address over HTTPS before enabling its redirect.", "conflict");
		}
	}
	const host = activate ? domain.domain : newsletter.archiveSubdomain;
	const $set = {};
	const $unset = {};
	if (host) $set.archiveHost = host;
	else $unset.archiveHost = 1;
	if (activate && redirectWww) $set.archiveRedirectWww = true;
	else $unset.archiveRedirectWww = 1;
	const result = await Newsletter.updateOne(
		{ accountId: account._id, _id: newsletter._id, slug: newsletter.slug, fromEmail: newsletter.fromEmail, "mount.url": newsletter.mount?.url ?? { $exists: false }, ...websiteSnapshot(newsletter) },
		{ ...(Object.keys($set).length && { $set }), ...(Object.keys($unset).length && { $unset }) },
	);
	if (!result.matchedCount) throw domainError("The website changed while you were checking it. Try again.", "conflict");
	revalidateArchive();
	return domain;
}

async function releaseWebsite(domain) {
	const website = domain.apexWebsite;
	if (website) {
		await releaseArchiveHost({ archiveHost: domain.domain, customHostname: website.customHostname }, { hostnameFirst: true });
		const www = `www.${domain.domain}`;
		if (domain.archiveHost !== www && (website.wwwRequested || website.wwwCustomHostname)) {
			await releaseArchiveHost({ archiveHost: www, customHostname: website.wwwCustomHostname }, { hostnameFirst: true });
		}
	}
	await releaseArchiveHost(domain);
}

export async function checkDomain({ account, domainId, verify = true }) {
	await connectDb();
	const provider = getEmailProvider();
	const domain = await moveToProvider({ account, domain: await findDomain(account, domainId), provider });
	const [{ isUnchanged, set }, archive] = await Promise.all([readStatus({ account, domain, provider, verify }), readArchiveHost(domain)]);
	const checked = await saveStatus({
		account,
		domain,
		set: { ...set, ...archive, ...(!isUnchanged && { checkedAt: new Date() }) },
	});
	if (checked.archiveHostVerified !== domain.archiveHostVerified) await syncArchiveHosts(account._id);
	return checked.apexWebsite && getCustomHostnameConfig() ? checkApexWebsite(account, checked) : checked;
}

function isRecent(date) {
	return Boolean(date) && Date.now() - new Date(date).getTime() < READ_EVERY_MS;
}

// The archive subdomain waits for Check now: a newsletter moving its archive there refreshes the archive's cached
// pages, which Next.js refuses while a page renders.
function isWaiting(domain, provider) {
	const isSetUp = domain.verified && domain.dkimStatus === "SUCCESS" && domain.mailFromStatus === "SUCCESS" && domain.dmarc?.status === "found";
	return (domain.provider ?? "ses") === provider.id && !isSetUp && !isRecent(domain.checkedAt) && !isRecent(domain.readAt);
}

// For the Domains page: a domain still being set up is read again, at most once a minute and without the provider's
// verification budget, as PostShiba keeps checking DNS on its own. One from another provider waits for Check now,
// which adds it at this one.
export async function refreshDomains(account, domains) {
	const provider = getEmailProvider();
	if (!provider.isConfigured()) return domains;
	await connectDb();
	return Promise.all(
		domains.map(async (domain) => {
			if (!isWaiting(domain, provider)) return domain;
			try {
				const { set } = await readStatus({ account, domain, provider, verify: false });
				return await saveStatus({ account, domain, set: { ...set, readAt: new Date() } });
			} catch (error) {
				console.warn(`[domains] ${domain.domain} not read again: ${error.message}`);
				return domain;
			}
		})
	);
}

// The unique index makes the first account to add a domain its only owner, even with two at once.
// sendingOnly: no archive host, so nothing is set up at Cloudflare for a website on it.
export async function addDomain({ account, domain: domainInput, archiveHost: archiveInput, sendingOnly = false, redirectWww = false }) {
	await connectDb();
	const domain = normalizeDomainInput(domainInput);
	const domainProblem = getDomainProblem(domain);
	if (domainProblem) throw domainError(domainProblem);
	const archiveHost = sendingOnly ? undefined : normalizeHostInput(archiveInput) || `news.${domain}`;
	const archiveProblem = archiveHost && getArchiveHostProblem(archiveHost, domain);
	if (archiveProblem) throw domainError(archiveProblem);

	const apex = archiveHost === domain;
	if (redirectWww && !apex) throw domainError("The www redirect is available for a bare-domain website.");
	if (apex) {
		apexConfig(domain);
		await assertApexClaim(domain);
	}
	if (archiveHost && archiveHost !== domain && getTrustedArchiveHosts().includes(archiveHost)) {
		const claimed = await Domain.exists({
			domain: { $in: [archiveHost, archiveHost.replace(/^www\./, "")] },
			apexWebsite: { $exists: true },
		}).setOptions({ crossAccount: true });
		if (claimed) throw domainError("That website is already connected to another domain.", "conflict");
	}

	const provider = getEmailProvider();
	let created;
	try {
		created = await Domain.create({
			accountId: account._id,
			domain,
			...(apex ? { apexWebsite: { wwwRequested: redirectWww } } : archiveHost && { archiveHost }),
			mailFromDomain: provider.getMailFromDomain(domain),
			provider: provider.id,
		});
	} catch (error) {
		if (error?.code !== 11000) throw error;
		const isOwn = await Domain.exists({ accountId: account._id, domain });
		throw domainError(isOwn ? `${domain} is already added` : `${domain} is used by another FlockStack account`, "conflict");
	}

	try {
		const { providerDomainId } = await provider.addDomain({ account, domain });
		if (providerDomainId) await Domain.updateOne({ accountId: account._id, _id: created._id }, { $set: { providerDomainId } });
	} catch (error) {
		// Nothing was sent from it yet: the claim goes, so the account can try again.
		await Domain.deleteOne({ accountId: account._id, _id: created._id });
		throw error;
	}
	// The provider starts checking a new domain on its own: reading it is enough.
	return checkDomain({ account, domainId: created._id, verify: false });
}

// At the provider it was added at. One that isn't the active provider anymore may not be set up any longer.
export async function removeAtProvider({ account, domain }) {
	const active = getEmailProvider();
	const owner = getProvider(domain.provider ?? "ses") ?? active;
	try {
		await owner.removeDomain({ account, domain });
	} catch (error) {
		if (owner === active) throw error;
		console.error(`[domains] ${owner.name} didn't remove ${domain.domain}: ${error.message}`);
	}
}

export async function removeDomain({ account, domainId }) {
	await connectDb();
	const domain = await findDomain(account, domainId);
	const newsletterIds = (await Newsletter.find({ accountId: account._id }).select({ fromEmail: 1 }).lean())
		.filter(({ fromEmail }) => getEmailDomain(fromEmail) === domain.domain)
		.map(({ _id }) => _id);
	const isInUse =
		newsletterIds.length > 0 &&
		(await Campaign.exists({ accountId: account._id, newsletterId: { $in: newsletterIds }, status: { $in: ACTIVE_CAMPAIGN_STATUSES } }));
	if (isInUse) {
		throw domainError(`A campaign is sending or scheduled from ${domain.domain}. Wait until it's sent or cancel it first.`, "conflict");
	}

	await releaseWebsite(domain);
	await removeAtProvider({ account, domain });
	await Domain.deleteOne({ accountId: account._id, _id: domain._id });
	await syncArchiveHosts(account._id);
	return { removed: domain.domain };
}

// An account's purge: every domain at its provider, and its archive subdomain at Cloudflare. Its campaigns are gone already.
export async function releaseDomains(account) {
	await connectDb();
	for (const domain of await Domain.find({ accountId: account._id }).lean()) {
		await releaseWebsite(domain);
		await removeAtProvider({ account, domain });
		await Domain.deleteOne({ accountId: account._id, _id: domain._id });
	}
}
