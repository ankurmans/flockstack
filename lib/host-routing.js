import { getSlugForSharedHost } from "./archive-hosts.js";
import { getAppHost, getSharedDomain } from "./config.js";
import { isBareDomainOrWww } from "./root-domain.js";
import { isReservedSlug } from "./reserved-slugs.js";

// Hosts change only when a domain is checked or removed, so each instance keeps answers for a minute.
const CACHE_TTL_MS = 60_000;
const MAX_CACHED_HOSTS = 5000;
const cache = new Map();

function toHostname(host) {
	return String(host ?? "")
		.toLowerCase()
		.split(":")[0];
}

function isAppHost(hostname) {
	return (
		hostname === toHostname(getAppHost()) ||
		hostname === "localhost" ||
		hostname === "127.0.0.1" ||
		hostname.endsWith(".vercel.app") ||
		hostname.endsWith(".workers.dev")
	);
}

// The shared domain can be the app's own, as flockstack.io is on FlockStack Cloud: www, r, cdn and the other
// reserved subdomains, and every name under them, stay FlockStack's.
function isReservedSharedHost(hostname, sharedDomain) {
	return isReservedSlug(hostname.slice(0, -sharedDomain.length - 1).split(".").pop());
}

async function findArchiveRoute(hostname) {
	const mayRedirect = isBareDomainOrWww(hostname);
	const hit = mayRedirect ? null : cache.get(hostname);
	if (hit && hit.expiresAt > Date.now()) return hit.route;
	// Load the database only for a request outside the app's own host.
	const [{ connectDb }, { default: Newsletter }] = await Promise.all([import("./db.js"), import("../models/Newsletter.js")]);
	await connectDb();
	const newsletter = await Newsletter.findOne(
		{ $or: [{ archiveHost: hostname }, { archiveApex: hostname }, { archiveSubdomain: hostname }, { archiveWww: hostname }] },
		"slug archiveHost archiveApex archiveWww archiveRedirectWww",
		{ crossAccount: true },
	).lean();
	const route = { slug: newsletter?.slug ?? null };
	if (newsletter?.archiveApex === hostname || newsletter?.archiveWww === hostname) route.websiteCheck = true;
	if (newsletter?.archiveRedirectWww && newsletter.archiveWww === hostname && newsletter.archiveHost === newsletter.archiveApex && hostname !== newsletter.archiveHost) {
		route.redirectHost = newsletter.archiveHost;
	}
	if (!mayRedirect) {
		if (cache.size >= MAX_CACHED_HOSTS) cache.clear();
		cache.set(hostname, { route, expiresAt: Date.now() + CACHE_TTL_MS });
	}
	return route;
}

// Which newsletter a request's host serves: <slug>.<shared domain>, or a customer's verified custom website.
// null is the app itself. A canceled account's host keeps resolving, so its unsubscribe and tracking links work.
export async function resolveArchiveHost(host) {
	const hostname = toHostname(host);
	if (!hostname || isAppHost(hostname)) return { isArchiveHost: false, slug: null };
	const sharedDomain = getSharedDomain();
	if (sharedDomain && (hostname === sharedDomain || hostname.endsWith(`.${sharedDomain}`))) {
		if (isReservedSharedHost(hostname, sharedDomain)) return { isArchiveHost: false, slug: null };
		return { isArchiveHost: true, slug: getSlugForSharedHost(hostname, sharedDomain) };
	}
	try {
		return { isArchiveHost: true, ...await findArchiveRoute(hostname) };
	} catch (error) {
		console.error(`[host-routing] Could not look up ${hostname}: ${error.message}`);
		return { isArchiveHost: true, slug: null };
	}
}
