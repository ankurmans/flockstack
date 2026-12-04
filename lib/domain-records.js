import { rootDomain } from "@/lib/root-domain";

// The DNS records a customer adds for one domain, grouped by what each does, with its status in words.
const SES_STATUSES = {
	SUCCESS: { label: "Found", tone: "good" },
	PENDING: { label: "Waiting for DNS", tone: "wait" },
	TEMPORARY_FAILURE: { label: "Retrying", tone: "wait" },
	FAILED: { label: "Not found, check the records", tone: "bad" },
	NOT_STARTED: { label: "Not set up", tone: "none" },
};

function sesStatus(status) {
	return SES_STATUSES[status] ?? SES_STATUSES.PENDING;
}

const DMARC_STATUSES = {
	found: { label: "Found", tone: "good" },
	multiple: { label: "More than one record, keep one", tone: "bad" },
	invalid: { label: "Not valid, check the record", tone: "bad" },
};

// A parent domain's record covers the domain too.
function dmarcStatus({ domain, dmarc }) {
	const status = DMARC_STATUSES[dmarc?.status] ?? { label: "Recommended", tone: "none" };
	return dmarc?.status === "found" && dmarc.host !== domain ? { ...status, label: `Found on ${dmarc.host}` } : status;
}

// The archive subdomain as a Cloudflare custom hostname (lib/custom-hostnames.js), on FlockStack Cloud on Cloudflare.
const HOSTNAME_STATUSES = {
	pending_validation: { label: "Waiting for DNS", tone: "wait" },
	pending_certificate: { label: "Issuing the certificate", tone: "wait" },
	active: { label: "Found", tone: "good" },
	blocked: { label: "Refused by Cloudflare, contact support", tone: "bad" },
	conflict: { label: "Used by another FlockStack account", tone: "bad" },
	unavailable: { label: "Not checked, try again in a minute", tone: "wait" },
};

function archiveStatus(domain) {
	if (domain.archiveHostVerified) return { label: "Found", tone: "good" };
	return HOSTNAME_STATUSES[domain.customHostname?.state] ?? HOSTNAME_STATUSES.pending_validation;
}

function describeArchive(domain) {
	const base = `Your website, tracked links and unsubscribe links on ${domain.archiveHost}.`;
	return domain.customHostname?.records?.length > 0 ? `${base} The TXT records let Cloudflare verify it and issue its certificate sooner.` : base;
}

const COUNTS = { 1: "One", 2: "Two", 3: "Three" };

// SES signs with three CNAMEs, PostShiba with one.
function describeRecords(records) {
	const types = [...new Set(records.map(({ type }) => type))];
	if (!COUNTS[records.length] || types.length !== 1) return "";
	return ` ${COUNTS[records.length]} ${types[0]} record${records.length === 1 ? "" : "s"}.`;
}

// A record's name as most DNS providers ask for it: they add the zone themselves, and take @ for the zone itself.
export function getDnsHost(name, zone) {
	const host = String(name ?? "")
		.toLowerCase()
		.replace(/\.$/, "");
	if (host === zone) return "@";
	return host.endsWith(`.${zone}`) ? host.slice(0, -zone.length - 1) : host;
}

// Statuses come in SES's words; the PostShiba adapter maps its own to them (lib/email-provider/postshiba-rules.js).
// Without an archive target the server doesn't host archives on customers' domains, so there's no archive step.
export const APEX_DNS_HELP = "Use a DNS-only CNAME at @ with apex flattening (automatic on Cloudflare), or an ALIAS/ANAME at @ if your DNS provider offers equivalent flattening to this target. If your provider only accepts A/AAAA at @, choose a subdomain or move authoritative DNS to a provider that supports flattening. FlockStack does not supply Cloudflare Apex Proxying IPs.";

function websiteStep({ key, title, description, hostname, customHostname, cnameTarget, withHost }) {
	return {
		key, title, description,
		status: customHostname?.state === "active" ? { label: "DNS and HTTPS ready", tone: "good" } : HOSTNAME_STATUSES[customHostname?.state] ?? HOSTNAME_STATUSES.pending_validation,
		records: [
			withHost({ type: "CNAME", name: hostname, value: cnameTarget }),
			...(customHostname?.records ?? []).map(({ type, name, value }) => withHost({ type, name, value })),
		],
	};
}

export function getDomainSetup(domain, { cnameTarget, apexIsPrimary = false }) {
	const zone = rootDomain(domain.domain);
	const withHost = (record) => ({ ...record, host: getDnsHost(record.name, zone) });
	const records = (domain.records ?? []).map(withHost);
	const dkim = records.filter(({ purpose }) => purpose === "dkim");
	return [
		{
			key: "dkim",
			title: "Signature (DKIM)",
			description: `Proves the emails come from you.${describeRecords(dkim)}`,
			status: sesStatus(domain.dkimStatus),
			records: dkim,
		},
		{
			key: "mail-from",
			title: "Return path",
			description: `Bounces come back to ${domain.mailFromDomain}, so SPF passes for your domain.`,
			status: sesStatus(domain.mailFromStatus),
			records: records.filter(({ purpose }) => purpose === "mail-from"),
		},
		...(cnameTarget && domain.archiveHost
			? [
					{
						key: "archive",
						title: apexIsPrimary ? "Previous website address" : "Website and links",
						description: apexIsPrimary ? `Keep ${domain.archiveHost} connected for links already sent and for rollback.` : describeArchive(domain),
						status: archiveStatus(domain),
						records: [
							withHost({ type: "CNAME", name: domain.archiveHost, value: cnameTarget }),
							...(domain.customHostname?.records ?? []).map(({ type, name, value }) => withHost({ type, name, value })),
						],
					},
				]
			: []),
		...(cnameTarget && domain.apexWebsite ? [websiteStep({
			key: "apex-website",
			title: "Bare-domain website",
			description: `${APEX_DNS_HELP} Keep your email records and any existing newsletter hostname in place. Add any verification TXT records shown here.`,
			hostname: domain.domain,
			customHostname: domain.apexWebsite.customHostname,
			cnameTarget, withHost,
		})] : []),
		...(cnameTarget && domain.apexWebsite?.wwwRequested && domain.archiveHost !== `www.${domain.domain}` ? [websiteStep({
			key: "apex-www",
			title: "Optional www redirect",
			description: "Use a DNS-only CNAME and add any verification TXT records shown here. Enable the redirect after the bare domain and www both work over HTTPS.",
			hostname: `www.${domain.domain}`,
			customHostname: domain.apexWebsite.wwwCustomHostname,
			cnameTarget, withHost,
		})] : []),
		{
			key: "dmarc",
			title: "DMARC",
			description:
				"Tells inboxes what to do with emails that fail the checks. Gmail and Yahoo require one from bulk senders. Start with p=none, then move to p=quarantine once your reports look clean.",
			status: dmarcStatus(domain),
			records: [withHost({ type: "TXT", name: `_dmarc.${domain.domain}`, value: "v=DMARC1; p=none;" })],
		},
	];
}

// What a domain can do right now, in a few words.
export function getDomainSummary(domain, { cnameTarget }) {
	if (domain.verified && domain.apexWebsite && domain.apexWebsite.customHostname?.state !== "active" && !domain.archiveHostVerified) return { label: "Sending ready, website waiting", tone: "wait" };
	if (domain.verified && (domain.archiveHostVerified || !cnameTarget || !domain.archiveHost)) return { label: "Ready", tone: "good" };
	if (domain.verified) return { label: "Sending ready, website waiting", tone: "wait" };
	if (domain.dkimStatus === "FAILED") return { label: "Records not found", tone: "bad" };
	return { label: "Waiting for DNS", tone: "wait" };
}
