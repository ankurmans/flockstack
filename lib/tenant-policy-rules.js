import { isOnFreeTier } from "./plans.js";

// The SES reputation policy of an account's tenant. A Free account's is strict: SES pauses it on a smaller finding, before it
// costs the sending reputation every customer shares. A paid one, or any account on a self-hosted server, is standard.
export function getReputationPolicy(account) {
	return isOnFreeTier(account) ? "strict" : "standard";
}
