import "server-only";

// Google Web Risk (the commercial Safe Browsing) is the only service FlockStack asks whether an address is known for
// phishing or malware; tests get tests/stubs/web-risk.mjs. Without WEB_RISK_API_KEY nothing is checked. One address per
// request, which is how uris.search works; the first 100,000 a month are free.
const ENDPOINT = "https://webrisk.googleapis.com/v1/uris:search";
const THREAT_TYPES = ["MALWARE", "SOCIAL_ENGINEERING", "UNWANTED_SOFTWARE"];
const TIMEOUT_MS = 5000;

export function isWebRiskConfigured() {
	return Boolean(process.env.WEB_RISK_API_KEY);
}

// The threat types Google lists the address under, an empty list when it lists none. Throws when Google can't answer.
export async function searchUri(uri) {
	const params = new URLSearchParams({ uri, key: process.env.WEB_RISK_API_KEY });
	for (const type of THREAT_TYPES) params.append("threatTypes", type);
	const response = await fetch(`${ENDPOINT}?${params}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
	if (!response.ok) throw new Error(`Web Risk answered ${response.status}`);
	const body = await response.json();
	return body?.threat?.threatTypes ?? [];
}
