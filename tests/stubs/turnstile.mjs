// Cloudflare Turnstile, answered from memory: off unless a test turns it on, and only the token "pass" passes.
let siteKey = null;
export const checked = [];

export function setTurnstileSiteKey(value) {
	siteKey = value;
}

export function getTurnstileSiteKey() {
	return siteKey;
}

export async function verifyTurnstile(token, ip) {
	if (!siteKey) return true;
	checked.push({ token, ip });
	return token === "pass";
}
