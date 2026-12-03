import { getDomain, parse } from "tldts";

// The registrable domain, from the Public Suffix List: example.co.uk for news.example.co.uk, the DNS zone its records
// go in. Private suffixes count too (example.us.com): their registries give each customer a zone of their own.
export function rootDomain(hostOrEmail) {
	const host = String(hostOrEmail ?? "")
		.toLowerCase()
		.split("@")
		.pop()
		.trim()
		.replace(/\.$/, "");
	return getDomain(host, { allowPrivateDomains: true }) ?? host;
}

export function isBareDomain(host) {
	const { domain, isIcann, isPrivate } = parse(host, { allowPrivateDomains: true });
	return domain === host && Boolean(isIcann || isPrivate);
}

export function isBareDomainOrWww(host) {
	return isBareDomain(host.startsWith("www.") ? host.slice(4) : host);
}
