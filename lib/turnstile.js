import "server-only";

// Cloudflare Turnstile on the sign-in form: a new email has to pass it before FlockStack emails it a code, so scripts can't
// open accounts or send codes to strangers by the thousand. Off without both keys; tests get tests/stubs/turnstile.mjs.
const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TIMEOUT_MS = 5000;

export function getTurnstileSiteKey() {
	return process.env.TURNSTILE_SITE_KEY && process.env.TURNSTILE_SECRET_KEY ? process.env.TURNSTILE_SITE_KEY : null;
}

// true when the token passed, false when Cloudflare refused it. Cloudflare not answering lets the person through: the rate
// limits still hold, and an outage there must not lock everyone out.
export async function verifyTurnstile(token, ip) {
	if (!getTurnstileSiteKey()) return true;
	if (!token) return false;
	const body = new URLSearchParams({ secret: process.env.TURNSTILE_SECRET_KEY, response: String(token) });
	if (ip) body.set("remoteip", ip);
	try {
		const response = await fetch(VERIFY_URL, { method: "POST", body, signal: AbortSignal.timeout(TIMEOUT_MS) });
		if (!response.ok) throw new Error(`Turnstile answered ${response.status}`);
		return (await response.json())?.success === true;
	} catch (error) {
		console.error("[turnstile] Could not check a token:", error.message);
		return true;
	}
}
