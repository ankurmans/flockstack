import { isSignedWithAppKey, signWithAppKey } from "./app-keys.js";

const KEY = "apex-website-proof";
const MAX_AGE = 5 * 60_000;

export function createWebsiteProof(host, slug, now = Date.now()) {
	return `${now}.${signWithAppKey(KEY, `${host}:${slug}:${now}`)}`;
}

export function verifyWebsiteProof(proof, host, slug, now = Date.now()) {
	const [timestamp, signature, extra] = String(proof ?? "").split(".");
	const time = Number(timestamp);
	return extra === undefined && Number.isSafeInteger(time) && time <= now && time > now - MAX_AGE &&
		isSignedWithAppKey(KEY, `${host}:${slug}:${timestamp}`, signature);
}
