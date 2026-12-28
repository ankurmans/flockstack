"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { findUserByEmail } from "@/lib/accounts";
import { notifyActivity } from "@/lib/alerts";
import { SIGNIN_NOT_ALLOWED_MESSAGE, SIGNUP_ERRORS, getAuth, getAuthCallContext, getSignupError, isAppleEnabled, isGoogleEnabled, sendSigninCodeEmail } from "@/lib/auth";
import { isCloud, isEmailAllowed } from "@/lib/config";
import { isDisposableDomain } from "@/lib/disposable-domains";
import { getCanonicalEmail } from "@/lib/email-aliases";
import { isExpiredOAuthQuery, readOAuthQueryField } from "@/lib/oauth-rules";
import { getClientIp, isRateLimited } from "@/lib/rate-limit";
import { verifyTurnstile } from "@/lib/turnstile";
import { normalizeEmail, toSafeNextPath } from "@/lib/validation";

const CODES_PER_IP = { name: "signin-code-ip", limit: 10, window: "15 m" };
const CODES_PER_EMAIL = { name: "signin-code-email", limit: 5, window: "15 m" };
// Each code also dies after 3 wrong tries (Better Auth's emailOTP).
const CHECKS_PER_IP = { name: "signin-check-ip", limit: 30, window: "15 m" };
const CODE_PATTERN = /^\d{6}$/;
const OAUTH_EXPIRED_MESSAGE = "This sign-in link expired. Go back to the app and connect FlockStack again.";

// The allowlist is checked after the rate limits, so the form can't be used to test addresses quickly.
export async function sendSigninCode(_state, formData) {
	const email = normalizeEmail(formData.get("email"));
	if (!email) return { error: "Enter a valid email" };

	const ip = getClientIp(await headers());
	// Counted per inbox: every dot and +tag of a Gmail address reaches the same one (lib/email-aliases.js).
	const inbox = getCanonicalEmail(email) ?? email;
	if ((await isRateLimited({ ...CODES_PER_IP, key: ip })) || (await isRateLimited({ ...CODES_PER_EMAIL, key: inbox }))) {
		return { error: "Too many codes. Try again in 15 minutes." };
	}
	if (!isEmailAllowed(email)) return { error: SIGNIN_NOT_ALLOWED_MESSAGE };
	// No code to a throwaway inbox that can't sign up anyway; one that has an account from before still signs in.
	const isNew = !(await findUserByEmail(email));
	if (isCloud() && isNew && isDisposableDomain(email.split("@")[1])) {
		return { error: SIGNUP_ERRORS.email_disposable };
	}
	// Only a new email is checked: someone who has an account signs in as before.
	if (isNew && !(await verifyTurnstile(formData.get("cf-turnstile-response"), ip))) {
		return { error: "Check the box to show you're not a bot, then try again." };
	}
	try {
		await sendSigninCodeEmail(email);
	} catch (error) {
		console.error("[signin] Could not send a code:", error.message);
		return { error: "Couldn't send the code. Try again in a minute." };
	}
	return { email };
}

// The first sign-in creates the user, and the user's account with it (lib/auth.js). With an app's
// authorization request, Better Auth carries on with it and answers where to go: the consent page, or back
// to the app if it's already allowed.
export async function verifySigninCode(_state, formData) {
	const email = normalizeEmail(formData.get("email"));
	const code = String(formData.get("code") ?? "").replace(/\s/g, "");
	if (!email) return { error: "Enter a valid email" };
	if (!CODE_PATTERN.test(code)) return { email, error: "Enter the 6-digit code" };

	const requestHeaders = await headers();
	if (await isRateLimited({ ...CHECKS_PER_IP, key: getClientIp(requestHeaders) })) {
		return { email, error: "Too many tries. Try again in 15 minutes." };
	}
	if (!isEmailAllowed(email)) return { email, error: SIGNIN_NOT_ALLOWED_MESSAGE };
	const oauthQuery = readOAuthQueryField(formData.get("oauth_query"));
	let oauthNext = null;
	try {
		const auth = await getAuth();
		if (oauthQuery) {
			const context = await getAuthCallContext("/sign-in/email-otp");
			oauthNext = (await auth.api.signInEmailOTP({ body: { email, otp: code, oauth_query: oauthQuery }, ...context }))?.url ?? null;
		} else {
			await auth.api.signInEmailOTP({ body: { email, otp: code }, headers: requestHeaders });
		}
	} catch (error) {
		const refusal = getSignupError(error?.body?.code);
		if (refusal) return { email, error: refusal };
		return { email, error: isExpiredOAuthQuery(error) ? OAUTH_EXPIRED_MESSAGE : "This code is wrong or expired" };
	}
	await notifyActivity(["New sign-in", email], { withUserAgent: true });
	redirect(oauthNext ?? toSafeNextPath(formData.get("next")));
}

export async function signinWithGoogle(formData) {
	if (!isGoogleEnabled()) redirect("/signin");
	await signinWithProvider("google", formData);
}

export async function signinWithApple(formData) {
	if (!isAppleEnabled()) redirect("/signin");
	await signinWithProvider("apple", formData);
}

// Google and Apple send refusals back to /signin with Better Auth's error code in ?error=. An app's authorization
// request goes along through them, and Better Auth carries on with it after the callback.
async function signinWithProvider(provider, formData) {
	const oauthQuery = readOAuthQueryField(formData.get("oauth_query"));
	let url;
	try {
		({ url } = await (await getAuth()).api.signInSocial({
			body: {
				provider,
				callbackURL: toSafeNextPath(formData.get("next")),
				errorCallbackURL: oauthQuery ? `/signin?${oauthQuery}` : "/signin",
				...(oauthQuery && { oauth_query: oauthQuery }),
			},
		}));
	} catch (error) {
		if (!isExpiredOAuthQuery(error)) throw error;
		url = `/signin?${oauthQuery}`;
	}
	redirect(url);
}

export async function signOut() {
	await (await getAuth()).api.signOut({ headers: await headers() });
	redirect("/signin");
}
