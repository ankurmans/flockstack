import "server-only";
import { sendAlert } from "@/lib/alerts";
import { markdownToHtml } from "@/lib/markdown";
import { findLinks } from "@/lib/ready-check";
import { isWebRiskConfigured, searchUri } from "@/lib/web-risk";

// A phishing or malware link in one free newsletter costs the sending reputation every customer shares, so an issue's links
// are looked up before it goes out. maxLinks: more than an honest issue has; an issue with more is refused, not half checked.
export const LINK_SAFETY = { maxLinks: 150, concurrency: 8 };

export function getContentLinks({ format, html, markdown }) {
	return findLinks(format === "markdown" ? markdownToHtml(markdown ?? "") : (html ?? ""));
}

// { unsafe: [{ url, threats }], unchecked, tooMany }. An address Google couldn't answer for is counted in unchecked and lets
// the send go: Google being down is no reason to stop every newsletter.
export async function findUnsafeLinks(urls) {
	const result = { unsafe: [], unchecked: 0, tooMany: false };
	if (!isWebRiskConfigured() || urls.length === 0) return result;
	if (urls.length > LINK_SAFETY.maxLinks) return { ...result, tooMany: true };
	const queue = [...urls];
	async function work() {
		while (queue.length > 0) {
			const url = queue.shift();
			try {
				const threats = await searchUri(url);
				if (threats.length > 0) result.unsafe.push({ url, threats });
			} catch (error) {
				result.unchecked += 1;
				console.error(`[link-safety] ${url} not checked:`, error?.message);
			}
		}
	}
	await Promise.all(Array.from({ length: LINK_SAFETY.concurrency }, work));
	result.unsafe.sort((a, b) => urls.indexOf(a.url) - urls.indexOf(b.url));
	return result;
}

const THREAT_WORDS = { MALWARE: "malware", SOCIAL_ENGINEERING: "phishing", UNWANTED_SOFTWARE: "unwanted software" };

export function describeThreats(threats) {
	return [...new Set(threats.map((threat) => THREAT_WORDS[threat] ?? threat.toLowerCase()))].join(", ");
}

// What the writer reads when a send is refused, or null.
export function getLinkSafetyProblem({ unsafe, tooMany }) {
	if (tooMany) return `This issue has more than ${LINK_SAFETY.maxLinks} links, more than FlockStack can check before it sends. Remove some to send it.`;
	if (unsafe.length === 0) return null;
	const list = unsafe.map(({ url, threats }) => `${url} (${describeThreats(threats)})`).join(", ");
	return `Google lists ${unsafe.length === 1 ? "a link" : `${unsafe.length} links`} in this issue as unsafe: ${list}. Remove ${unsafe.length === 1 ? "it" : "them"} to send the issue.`;
}

// Looks up every link of what is about to go out (an issue, an automation's emails) and returns the writer's problem, or
// null. A listed link also tells the admins: it is how a phishing account shows itself, and a false alarm is theirs to clear.
// contents: [{ format, html, markdown }]. what: "Campaign <id>" or "Automation <id>", for the admins.
export async function checkLinksBeforeSend({ accountId, contents, what }) {
	const urls = [...new Set(contents.flatMap((content) => getContentLinks(content)))];
	const found = await findUnsafeLinks(urls);
	const problem = getLinkSafetyProblem(found);
	if (found.unsafe.length > 0) {
		await sendAlert({
			accountId: null,
			key: `unsafe-link:${accountId}`,
			title: "A send was refused for an unsafe link",
			detail: `${what} of account ${accountId} links to ${found.unsafe.map(({ url, threats }) => `${url} (${describeThreats(threats)})`).join(", ")}.`,
			action: "Look at the account on the admin page: block it if it's phishing, or tell its owner if their site was hacked.",
			path: "/admin",
		});
	}
	return problem;
}
