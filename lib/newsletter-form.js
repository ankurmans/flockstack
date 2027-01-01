import { getArchiveUrls, getMountUpstream } from "./archive-hosts.js";
import { getCleanupSettings } from "./cleanup.js";
import { getConfirmationContent } from "./confirmation-content.js";
import { formatHeaderLines } from "./custom-headers.js";
import { formatWindow } from "./format.js";
import { REMINDER_HOURS } from "./newsletter-settings.js";
import { SLUG_CHANGES } from "./newsletters.js";
import { getUndoSeconds } from "./send-hold-rules.js";
import { getPostalAddress } from "./postal-address.js";
import { getSharedAddress, isOnSharedDomain } from "./sender-rules.js";

// The settings form's fields (FormNewsletter) as the newsletter has them saved: where the form starts, and what
// Discard goes back to. Without a newsletter, a new one's. The postal address is the one its emails print.
export function getNewsletterDraft({ newsletter, domains, sharedDomain, defaultPostalAddress = null }) {
	const from = getInitialFrom({ newsletter, domains, sharedDomain });
	const cleanup = getCleanupSettings(newsletter);
	return {
		name: newsletter?.name ?? "",
		slug: newsletter?.slug ?? "",
		isSlugEdited: Boolean(newsletter),
		imageUrl: newsletter?.imageUrl ?? "",
		fromName: newsletter?.fromName ?? "",
		fromLocal: from.local,
		fromDomain: from.domain,
		replyTo: newsletter?.replyTo ?? "",
		postalAddress: getPostalAddress(newsletter, defaultPostalAddress),
		isConfirmationRequired: newsletter ? Boolean(newsletter.requireConfirmation) : true,
		isSignupApproval: Boolean(newsletter?.signupApproval),
		isPrivateArchive: Boolean(newsletter?.privateArchive),
		confirmationEdits: null,
		isReminderEnabled: Boolean(newsletter?.confirmationReminder?.enabled),
		reminderHours: String(newsletter?.confirmationReminder?.delayHours ?? REMINDER_HOURS.default),
		confirmedRedirectUrl: newsletter?.confirmedRedirectUrl ?? "",
		isWelcomeEnabled: Boolean(newsletter?.welcome?.enabled),
		welcome: {
			subject: newsletter?.welcome?.subject ?? "",
			previewText: newsletter?.welcome?.previewText ?? "",
			markdown: newsletter?.welcome?.markdown ?? "",
		},
		isCleanupEnabled: newsletter ? cleanup.enabled : true,
		cleanup: { issues: String(cleanup.issues), days: String(cleanup.days) },
		isArchiveEnabled: newsletter ? Boolean(newsletter.archiveEnabled) : true,
		description: newsletter?.description ?? "",
		accentColor: newsletter?.accentColor ?? "",
		theme: newsletter?.brand?.theme ?? "classic",
		fontPair: newsletter?.brand?.fontPair ?? "sans",
		headerUrl: newsletter?.brand?.headerUrl ?? "",
		isEmailLogo: Boolean(newsletter?.brand?.emailLogo),
		publisher: newsletter?.brand?.publisher ?? "",
		// null until the writer chooses: the default (lib/issue-card.js) applies.
		issueCard: typeof newsletter?.brand?.issueCard === "boolean" ? newsletter.brand.issueCard : null,
		isCovers: Boolean(newsletter?.brand?.covers),
		isPreferencesLinked: Boolean(newsletter?.preferencesLink),
		isUtmTagged: Boolean(newsletter?.utmLinks),
		isShareButtons: Boolean(newsletter?.shareButtons),
		sendUndoSeconds: String(getUndoSeconds(newsletter)),
		isClaimCheckRequired: Boolean(newsletter?.requireClaimCheck),
		customHeaders: formatHeaderLines(newsletter?.customHeaders),
		authorBio: newsletter?.author?.bio ?? "",
		authorImageUrl: newsletter?.author?.imageUrl ?? "",
		socialLinks: newsletter?.socialLinks?.join("\n") ?? "",
	};
}

// The shared domain stands for the shared address, whose subdomain follows the slug.
export function getDraftFromEmail({ slug, fromLocal, fromDomain }, sharedDomain) {
	if (sharedDomain && fromDomain === sharedDomain) return getSharedAddress(slug || "slug", sharedDomain);
	return fromDomain ? `${fromLocal}@${fromDomain}` : "";
}

// Until it's edited, the built-in confirmation email follows the name and the description.
export function getDraftConfirmation({ name, description, confirmationEdits }, newsletter) {
	return confirmationEdits ?? getConfirmationContent({ name, description, confirmation: newsletter?.confirmation });
}

// What saving the draft sends, to tell whether it has unsaved changes. A collapsed email section sends nothing, so
// what it holds doesn't count.
export function getDraftKey(draft, { newsletter, sharedDomain }) {
	const { isSlugEdited, fromLocal, fromDomain, confirmationEdits, isWelcomeEnabled, welcome, ...fields } = draft;
	return JSON.stringify({
		...fields,
		fromEmail: getDraftFromEmail(draft, sharedDomain),
		...(draft.isConfirmationRequired
			? { confirmation: getDraftConfirmation(draft, newsletter) }
			: { isWelcomeEnabled, welcome }),
	});
}

// The website's address, without the trailing slash. archiveHost: the newsletter's own subdomain, if it has one; mount: its
// subfolder on the owner's site, once verified.
export function getWebsiteAddress({ slug, archiveHost, mount }, { sharedDomain, appUrl }) {
	return getArchiveUrls({ slug, archiveHost, mount }, { sharedDomain, appUrl }).siteIndex.replace(/\/$/, "");
}

// What saving a new slug changes, as lib/shared-sender.js, lib/archive-hosts.js and proxy.js do it. The shared
// address and the website follow the slug. The old subdomain keeps answering for the links in sent emails, which
// carry their own token, and stops showing pages, since it no longer names the newsletter.
export function getSlugChanges({ slug, savedSlug, archiveHost, mount, isShared, sharedDomain, appUrl }) {
	const changes = isShared ? [`Sends from ${getSharedAddress(slug, sharedDomain)}`] : [];
	if (mount?.url) {
		changes.push(`Your website stays at ${mount.url}: point your proxy at ${getMountUpstream({ slug }, { sharedDomain, appUrl })} once you save`);
	} else if (archiveHost) {
		changes.push(`Your website and its links stay on ${archiveHost}`);
	} else {
		changes.push(
			`Your website moves to ${getWebsiteAddress({ slug }, { sharedDomain, appUrl })}`,
			`Pages at ${getWebsiteAddress({ slug: savedSlug }, { sharedDomain, appUrl })} stop working, Read online links in sent issues included. Unsubscribe and tracked links in sent emails keep working.`
		);
	}
	changes.push(`You can change the slug ${SLUG_CHANGES.limit} times ${formatWindow(SLUG_CHANGES.window)}`);
	return changes;
}

// The saved address if it's on a domain the account can use, else the shared address, else the first domain.
function getInitialFrom({ newsletter, domains, sharedDomain }) {
	const [local = "", domain = ""] = String(newsletter?.fromEmail ?? "").split("@");
	if (isOnSharedDomain(newsletter?.fromEmail, sharedDomain)) return { local: "hi", domain: sharedDomain };
	if (domain && domains.some((item) => item.domain === domain)) return { local, domain };
	return { local: local || "hi", domain: sharedDomain ?? domains[0]?.domain ?? "" };
}
