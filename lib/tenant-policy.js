import "server-only";
import { connectDb } from "@/lib/db";
import { getEmailProvider } from "@/lib/email-provider";
import Account from "@/models/Account";

// The hourly check that every SES tenant has its plan's reputation policy (lib/tenant-policy-rules.js). One account failing
// is logged and tried again the next hour; the rest go on.
export async function syncTenantPolicies() {
	const provider = getEmailProvider();
	if (provider?.id !== "ses" || !provider.syncReputationPolicy) return null;
	await connectDb();
	const accounts = await Account.find({ "ses.tenantArn": { $type: "string" } }).select({ ses: 1, plan: 1, subscriptionStatus: 1, comp: 1 }).lean();
	let changed = 0;
	let failed = 0;
	for (const account of accounts) {
		try {
			if (await provider.syncReputationPolicy(account)) changed += 1;
		} catch (error) {
			failed += 1;
			console.error(`[tenant-policy] account ${account._id}'s policy not set: ${error.message}`);
		}
	}
	return { changed, failed };
}
