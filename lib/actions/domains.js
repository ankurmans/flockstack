import "server-only";
import * as z from "zod";
import { scoped } from "@/lib/account-scope";
import { defineAction } from "@/lib/actions/define-action";
import { dateOutput, idInput, toIso } from "@/lib/actions/shared";
import { getNewsletterHost } from "@/lib/archive-hosts";
import { getArchiveCnameTarget, getSharedDomain } from "@/lib/config";
import { getDomainSetup, getDomainSummary } from "@/lib/domain-records";
import { addDomain, changeApexWebsite, checkDomain, getApexNewsletter, removeDomain } from "@/lib/domains";
import { getSharedAddress, isSharedSenderReady, withActiveProvider } from "@/lib/sender-rules";
import Domain from "@/models/Domain";
import Newsletter from "@/models/Newsletter";

const GROUP = "Domains";

const RecordSchema = z.object({
	type: z.string(),
	name: z.string().describe("The full name"),
	host: z.string().describe("The name as most DNS providers ask for it, without the zone: _dmarc.news for news.example.com, @ for the zone itself"),
	value: z.string(),
});
const DomainSchema = z.object({
	id: z.string(),
	domain: z.string(),
	status: z.string().describe("In words: Ready, Waiting for DNS…"),
	verified: z.boolean().describe("The email provider verified it: newsletters can send from it"),
	archiveHostVerified: z.boolean().describe("The configured archive hostname points at FlockStack. Only used when setup lists an archive step"),
	archiveHost: z.string().nullable().describe("Configured archive hostname. For a staged bare domain this still shows the previous configured host, if any."),
	apexWebsite: z.object({
		host: z.string(),
		state: z.string(),
		canonicalHost: z.string().nullable(),
		wwwRequested: z.boolean(),
		wwwState: z.string().nullable(),
		redirectWww: z.boolean(),
	}).optional(),
	mailFromDomain: z.string(),
	dkimStatus: z.string(),
	mailFromStatus: z.string(),
	setup: z
		.array(
			z.object({
				key: z.string(),
				title: z.string(),
				description: z.string(),
				status: z.string(),
				records: z.array(RecordSchema),
			})
		)
		.describe("The DNS records to add at the domain's DNS provider, step by step"),
	checkedAt: dateOutput,
	verifiedAt: dateOutput,
	createdAt: dateOutput,
});

async function toDomain(stored) {
	const domain = withActiveProvider(stored);
	const cnameTarget = getArchiveCnameTarget();
	const website = domain.apexWebsite;
	const newsletter = website && await getApexNewsletter(domain);
	const canonicalHost = newsletter?.archiveHost ?? null;
	const apexIsPrimary = website && canonicalHost === domain.domain;
	return {
		id: String(domain._id),
		domain: domain.domain,
		status: getDomainSummary(domain, { cnameTarget }).label,
		verified: Boolean(domain.verified),
		archiveHostVerified: apexIsPrimary ? website.customHostname?.state === "active" : Boolean(domain.archiveHostVerified),
		archiveHost: apexIsPrimary ? domain.domain : domain.archiveHost ?? null,
		...(website && { apexWebsite: {
			host: domain.domain,
			state: website.customHostname?.state ?? "pending_validation",
			canonicalHost: canonicalHost ?? (domain.archiveHostVerified ? domain.archiveHost : null),
			wwwRequested: Boolean(website.wwwRequested),
			wwwState: (
				domain.archiveHost === `www.${domain.domain}` ? domain.customHostname : website.wwwCustomHostname
			)?.state ?? null,
			redirectWww: Boolean(newsletter?.archiveRedirectWww),
		} }),
		mailFromDomain: domain.mailFromDomain,
		dkimStatus: domain.dkimStatus ?? "PENDING",
		mailFromStatus: domain.mailFromStatus ?? "PENDING",
		setup: getDomainSetup(domain, { cnameTarget, apexIsPrimary }).map(({ key, title, description, status, records }) => ({
			key,
			title,
			description,
			status: status.label,
			records: records.map(({ type, name, host, value }) => ({ type, name, host, value })),
		})),
		checkedAt: toIso(domain.checkedAt),
		verifiedAt: toIso(domain.verifiedAt),
		createdAt: toIso(domain.createdAt),
	};
}

export const domainActions = [
	defineAction({
		name: "list_domains",
		tryWithoutPlan: true,
		title: "List domains",
		group: GROUP,
		description:
			"Lists the account's own sending domains with their DNS records and status as last checked, and each newsletter's shared address (hello@<slug>.<shared domain>), which works with no setup.",
		http: { method: "GET", path: "/domains" },
		readOnly: true,
		output: z.object({
			domains: z.array(DomainSchema),
			sharedDomain: z.string().nullable(),
			sharedAddresses: z
				.array(
					z.object({
						newsletterId: z.string(),
						newsletter: z.string(),
						fromEmail: z.string(),
						archiveHost: z.string().nullable(),
						ready: z.boolean().describe("Its subdomain is set up and verified: the newsletter can send from it"),
					})
				)
				.describe("Each newsletter's shared from address and archive host. Replies go to its reply-to, or to the account owner."),
		}),
		handler: async ({ account }) => {
			const sharedDomain = getSharedDomain();
			const [domains, newsletters] = await Promise.all([
				Domain.find(scoped(account)).sort({ createdAt: 1 }).lean(),
				Newsletter.find(scoped(account)).sort({ createdAt: 1 }).select({ name: 1, slug: 1, archiveHost: 1, sharedSender: 1 }).lean(),
			]);
			return {
				domains: await Promise.all(domains.map(toDomain)),
				sharedDomain,
				sharedAddresses: sharedDomain
					? newsletters.map((newsletter) => ({
							newsletterId: String(newsletter._id),
							newsletter: newsletter.name,
							fromEmail: getSharedAddress(newsletter.slug, sharedDomain),
							archiveHost: getNewsletterHost(newsletter, sharedDomain),
							ready: isSharedSenderReady(newsletter, { sharedDomain }),
						}))
					: [],
			};
		},
	}),
	defineAction({
		name: "add_domain",
		title: "Add a domain",
		group: GROUP,
		description:
			"Adds a domain to send from, in the account's own tenant at the email provider: emails are signed with DKIM and bounces return to a subdomain of it (rp.<domain> on PostShiba, bounce.<domain> on Amazon SES). The answer lists the DNS records to add; check_domain reads them once they're in. Newsletters can send from it once it's verified.",
		http: { method: "POST", path: "/domains", status: 201 },
		openWorld: true,
		rateLimit: { limit: 10, window: "1 h" },
		example: { domain: "example.com" },
		input: z.object({
			domain: z
				.string()
				.trim()
				.max(253)
				.describe("e.g. example.com. An address or a link works too: jane@example.com and https://www.example.com/about both add example.com."),
			archiveHost: z
				.string()
				.trim()
				.max(253)
				.optional()
				.describe("Used when the domain's setup lists an archive step: the bare domain itself or a subdomain for the archive and email links. Default: news.<domain>. The bare domain is staged until set_apex_website activates it."),
			redirectWww: z.boolean().optional().describe("Prepare www verification for an optional redirect when archiveHost is the bare domain."),
			sendingOnly: z
				.boolean()
				.optional()
				.describe("true: the domain only sends (a subdomain like newsletter.example.com), with no archive subdomain; the website stays on FlockStack's host or a subfolder of your site (set_newsletter_mount). Default false."),
		}),
		output: DomainSchema,
		handler: async ({ account, input }) => toDomain(await addDomain({ account, ...input })),
	}),
	defineAction({
		name: "check_domain",
		title: "Check a domain's DNS records",
		group: GROUP,
		description:
			"Asks the email provider and DNS again whether the domain's records are in, and looks up its DMARC record or its parent domain's. On PostShiba, a check within a minute of the last one answers what that one found. When its setup lists an archive step, the newsletter sending from the domain moves its archive and links to that subdomain once it points at FlockStack.",
		http: { method: "POST", path: "/domains/{id}/check" },
		idempotent: true,
		openWorld: true,
		rateLimit: { limit: 60, window: "1 h" },
		input: z.object({ id: idInput("domain") }),
		output: DomainSchema,
		handler: async ({ account, input }) => toDomain(await checkDomain({ account, domainId: input.id })),
	}),
	defineAction({
		name: "set_apex_website",
		title: "Set up a bare-domain website",
		group: GROUP,
		description: "Prepares or checks a bare-domain website, activates it after ownership, TLS and HTTPS routing are verified, or rolls it back to the previous hostname. Keeps the sending identity and the hostname routes needed by existing email links.",
		http: { method: "POST", path: "/domains/{id}/apex" },
		openWorld: true,
		destructive: true,
		rateLimit: { limit: 60, window: "1 h" },
		input: z.object({
			id: idInput("domain"),
			operation: z.enum(["prepare", "check", "activate", "rollback"]).describe("Prepare records, check DNS/TLS, activate the bare domain, or restore the previous address."),
			redirectWww: z.boolean().optional().describe("Prepare www on prepare, or enable a permanent redirect for public website requests on activate."),
			proof: z.string().max(64).optional().describe("For activate, the x-flockstack-website-proof header from a successful HTTPS HEAD /?flockstack-website-check=1 on the bare domain."),
			wwwProof: z.string().max(64).optional().describe("For activate with redirectWww, the same header from the www host."),
		}),
		output: DomainSchema,
		handler: async ({ account, input }) => toDomain(await changeApexWebsite({ account, ...input })),
	}),
	defineAction({
		name: "remove_domain",
		tryWithoutPlan: true,
		title: "Remove a domain",
		group: GROUP,
		description:
			"Removes a domain from the email provider, and its archive subdomain from FlockStack when its setup lists one. Newsletters on it can't send until they move to another address. Refused while a campaign from it is sending, paused or scheduled. Adding it again needs new DNS records.",
		http: { method: "DELETE", path: "/domains/{id}" },
		destructive: true,
		idempotent: true,
		openWorld: true,
		input: z.object({ id: idInput("domain") }),
		output: z.object({ removed: z.string().describe("The domain that was removed") }),
		handler: ({ account, input }) => removeDomain({ account, domainId: input.id }),
	}),
];
