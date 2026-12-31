import "server-only";
import { scoped } from "@/lib/account-scope";
import { getAiBinding } from "@/lib/ai";
import { readGeneratedImage } from "@/lib/ai-images";
import { returnAiRequest, takeAiRequest } from "@/lib/ai-usage";
import { COVER_ART_SIZE, COVER_IMAGE_MODEL, coverArtPrompt, getCoverArtKey, readCover } from "@/lib/cover-rules";
import { getImageStorage } from "@/lib/image-storage";
import Campaign from "@/models/Campaign";
import Newsletter from "@/models/Newsletter";

// Step 9 of a briefing run, when the newsletter has illustrated covers on (docs/COVERS-DESIGN.md): the picture is drawn once, kept in
// the IMAGES bucket, and named on the draft with the cover's words, which the share card route sets in type over it.
const DRAW_TIMEOUT_MS = 45_000;

async function drawArt(ai, cover) {
	const form = new FormData();
	for (const [name, value] of Object.entries({ prompt: coverArtPrompt(cover), ...COVER_ART_SIZE })) form.append(name, String(value));
	const encoded = new Response(form);
	// No AI Gateway here, unlike the other image model: it refuses the multipart stream this one takes.
	const drawing = ai.run(COVER_IMAGE_MODEL, { multipart: { body: encoded.body, contentType: encoded.headers.get("content-type") } });
	let timer;
	const late = new Promise((_, reject) => {
		timer = setTimeout(() => reject(new Error("The picture took too long")), DRAW_TIMEOUT_MS);
	});
	const response = await Promise.race([drawing, late]).finally(() => clearTimeout(timer));
	const image = readGeneratedImage(response?.image);
	if (!image) throw new Error("The model gave no usable picture");
	return image.bytes;
}

// Gives a briefing's draft its cover. Answers "drawn", "kept" (it has one already, as when a delivery is repeated), "off", or the
// reason it has none; an issue never waits or fails for its cover.
export async function addCover({ account, campaignId, newsletterId, idea }) {
	const cover = readCover(idea);
	if (!cover) return "off";
	const newsletter = await Newsletter.findOne(scoped(account, { _id: newsletterId })).select({ brand: 1 }).lean();
	if (!newsletter?.brand?.covers) return "off";
	const campaign = await Campaign.findOne(scoped(account, { _id: campaignId })).select({ status: 1, cover: 1 }).lean();
	if (campaign?.cover?.art) return "kept";
	if (campaign?.status !== "draft") return "off";
	if (getImageStorage() !== "r2") return "this server doesn't keep its images in R2";
	const { getCloudflareContext } = await import("@opennextjs/cloudflare");
	const { env } = await getCloudflareContext({ async: true });
	const ai = await getAiBinding();
	if (!ai || !env?.IMAGES) return "AI images aren't available on this server";
	if (!(await takeAiRequest(account)).allowed) return "today's AI requests are used up";
	try {
		const art = getCoverArtKey(newsletterId, campaignId);
		await env.IMAGES.put(art, await drawArt(ai, cover), { httpMetadata: { contentType: "image/jpeg", cacheControl: "public, max-age=31536000, immutable" } });
		await Campaign.updateOne(scoped(account, { _id: campaignId, status: "draft" }), { $set: { cover: { paper: cover.paper, kicker: cover.kicker, lines: cover.lines, art } } });
		return "drawn";
	} catch (error) {
		await returnAiRequest(account);
		console.error(`The cover of campaign ${campaignId} couldn't be drawn`, error);
		return "its picture couldn't be drawn";
	}
}
