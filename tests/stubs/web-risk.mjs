// Google Web Risk, answered from memory: a test lists the addresses Google would flag and reads what was asked.
export const requests = [];
let listed = new Map();
let failure = null;
let configured = true;

export function setListedUris(entries) {
	listed = new Map(Object.entries(entries));
}

export function setWebRiskFailure(error) {
	failure = error;
}

export function setWebRiskConfigured(value) {
	configured = value;
}

export function resetWebRisk() {
	requests.length = 0;
	listed = new Map();
	failure = null;
	configured = true;
}

export function isWebRiskConfigured() {
	return configured;
}

export async function searchUri(uri) {
	requests.push(uri);
	if (failure) throw failure;
	return listed.get(uri) ?? [];
}
