import Link from "next/link";
import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getWelcomePauseNotice } from "@/lib/account-state";
import { formatNumber, formatUsdCents } from "@/lib/format";
import { EXTRA_EMAILS, getUpgradeHref, getUpgradePlan } from "@/lib/plans";

// Shown near or over a plan limit: campaign sends stop at the limit, and so do welcome emails; signups don't.
// isWelcomePaused: the month's emails are used up while a newsletter has its welcome email on.
// lapsedPlan: the paid plan that ended (lib/free-plan.js getLapsedPlan): the account is on Free now, with all it made kept.
export default function BannerUsage({ usage, isWelcomePaused = false, lapsedPlan = null, hasUpgradeLink = true }) {
	const message = getMessage(usage, isWelcomePaused, lapsedPlan);
	if (!message) return null;

	return (
		<div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-amber-500/10 px-4 py-3 text-sm animate-enter">
			<p className="flex min-w-0 flex-1 basis-64 items-center gap-2.5">
				<TriangleAlert className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
				<span className="text-pretty">{message}</span>
			</p>
			{hasUpgradeLink && (
				<Button asChild size="sm">
					<Link href={getUpgradeHref(usage)}>{lapsedPlan ? "Upgrade" : getUpgradeLabel(usage)}</Link>
				</Button>
			)}
		</div>
	);
}

function getUpgradeLabel(usage) {
	const plan = getUpgradePlan(usage);
	return plan ? `Upgrade to ${plan.name}` : "Upgrade";
}

function getMessage(usage, isWelcomePaused, lapsedPlan) {
	const message = getUsageMessage(usage, isWelcomePaused);
	if (!lapsedPlan) return message;
	return (
		<>
			<span className="font-medium">Your {lapsedPlan.name} plan ended, so you&apos;re on Free.</span> Everything you made is kept.{" "}
			{message ?? `Free has ${formatNumber(usage.subscribersLimit)} subscribers and ${formatNumber(usage.emailsLimit)} emails a month.`}
		</>
	);
}

function getUsageMessage(usage, isWelcomePaused) {
	const { emailsSent, emailsLimit, extraEmailsLimit = 0, subscribers, subscribersLimit } = usage;
	if (emailsLimit === null) return null;
	const ceiling = emailsLimit + extraEmailsLimit;
	if (isWelcomePaused) {
		const { title, detail } = getWelcomePauseNotice(usage);
		return (
			<>
				<span className="font-medium">{title}.</span> {detail} Campaigns can&apos;t go out either.
			</>
		);
	}
	if (subscribers > subscribersLimit) {
		return `You have ${formatNumber(subscribers)} subscribers and your plan allows ${formatNumber(subscribersLimit)}. Campaigns can't go out until you upgrade or get under it, and nothing is deleted.`;
	}
	if (emailsSent >= ceiling) {
		return extraEmailsLimit
			? "This month's emails and extra emails are used up. Campaigns can't go out until you raise your extra emails limit, upgrade, or the month resets."
			: "This month's emails are used up. Campaigns can't go out until you upgrade or the month resets.";
	}
	if (extraEmailsLimit && emailsSent >= emailsLimit) {
		return `Your plan's ${formatNumber(emailsLimit)} emails are used up, so you're sending extra emails at ${formatUsdCents(EXTRA_EMAILS.pricePerThousand)} per 1,000, up to ${formatNumber(extraEmailsLimit)} this month.`;
	}
	if (subscribersLimit && subscribers >= subscribersLimit * 0.9) {
		return `You have ${formatNumber(subscribers)} of your plan's ${formatNumber(subscribersLimit)} subscribers. Past it, campaigns can't go out until you upgrade.`;
	}
	if (emailsSent >= emailsLimit * 0.9) {
		return `You've sent ${formatNumber(emailsSent)} of your ${formatNumber(emailsLimit)} emails this month.`;
	}
	return null;
}
