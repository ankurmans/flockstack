import { dateFromUrl } from "./urls.js";
import { decodeEntities } from "../editor-blocks.js";
import { getPrivateHostProblem } from "../webhook-url.js";
import { looseText } from "./text.js";

// A page as the engine reads it: its title, its readable text and its links, from HTML without a parser (Workers have none).
// Page text is untrusted: nothing here runs or follows anything, and what comes out is only ever handed to a model as data.
export const MAX_READABLE_CHARS = 20_000;
const LIST_LINKS = 25;
const LIST_DATES = 3;
const DATE_LINE = /^(?:(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day, )?(?:January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}, 20\d\d$/gm;

const DROPPED = ["script", "style", "noscript", "svg", "template", "iframe", "nav", "header", "footer", "aside", "form", "button", "select"];
const BLOCK_END = /<\/(?:p|div|section|article|li|ul|ol|h[1-6]|tr|table|blockquote|pre|figure|figcaption|dd|dt)\s*>|<br\s*\/?>/gi;

function dropElements(html, names) {
	let text = html.replace(/<!--[\s\S]*?-->/g, " ");
	for (const name of names) text = text.replace(new RegExp(`<${name}\\b[\\s\\S]*?</${name}\\s*>`, "gi"), " ");
	return text;
}

function innerOf(html, name) {
	const start = new RegExp(`<${name}\\b[^>]*>`, "i").exec(html);
	if (!start) return null;
	const end = html.toLowerCase().lastIndexOf(`</${name}`);
	return end > start.index ? html.slice(start.index + start[0].length, end) : null;
}

// The outermost elements of a name, in order, each with where it starts and ends.
function outermost(html, name) {
	const found = [];
	let depth = 0;
	let start = null;
	for (const tag of html.matchAll(new RegExp(`<(/?)${name}\\b[^>]*>`, "gi"))) {
		if (!tag[1]) {
			if (!depth) start = tag;
			depth += 1;
		} else if (depth) {
			depth -= 1;
			if (!depth) found.push({ start: start.index, end: tag.index + tag[0].length, inner: html.slice(start.index + start[0].length, tag.index) });
		}
	}
	return found;
}

function proseLength(html) {
	return [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p\s*>/gi)].reduce((total, [, inner]) => total + toText(inner).length, 0);
}

// Paragraphs of this much text are a story, not a teaser card.
const STORY_PROSE = 600;

// The part of the body that is the story. Usually the <article>, else <main>. Some sites keep <article> for the cards of other
// stories and put their own outside every one of them: read as the story, the cards gave other stories' headlines and figures as
// this page's, and none of its own. So of several, the one under the headline; and when none holds a story's worth of text and
// there is more of it under a headline outside them all, that.
function storyHtml(body) {
	const articles = outermost(body, "article").map((article) => ({ ...article, prose: proseLength(article.inner) }));
	if (articles.length < 2) return innerOf(body, "article") ?? innerOf(body, "main") ?? body;
	const headed = articles.find(({ inner }) => /<h1\b/i.test(inner));
	if (headed) return headed.inner;
	const [best, second] = [...articles].sort((a, b) => b.prose - a.prose);
	if (best.prose >= STORY_PROSE) return best.prose >= 2 * second.prose ? best.inner : innerOf(body, "article");
	const around = articles.reduceRight((html, { start, end }) => `${html.slice(0, start)} ${html.slice(end)}`, body);
	const headline = around.search(/<h1\b/i);
	return headline >= 0 && proseLength(around.slice(headline)) > best.prose ? around.slice(headline) : innerOf(body, "article");
}

// The page's headline as it shows it: the longest <h1> its title also gives (a logo or a section's name is not one, though the
// title may name the site too).
function headlineOf(html, title) {
	const known = looseText(title);
	let headline = "";
	for (const [, inner] of html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/gi)) {
		const text = toText(inner).replace(/\s+/g, " ").slice(0, 300);
		const loose = looseText(text);
		if (text.length > headline.length && loose.length >= 12 && (known.includes(loose) || (known && loose.includes(known)))) headline = text;
	}
	return headline;
}

function attribute(tag, name) {
	const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
	return match ? decodeEntities(match[1] ?? match[2] ?? match[3] ?? "").trim() : null;
}

function toText(html) {
	return decodeEntities(html.replace(BLOCK_END, "\n").replace(/<[^>]*>/g, " "))
		.split("\n")
		.map((line) => line.replace(/[ \t\f\v ]+/g, " ").trim())
		.filter(Boolean)
		.join("\n");
}

function readLinks(html, base) {
	const links = [];
	for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
		const href = attribute(match[1], "href");
		if (!href || href.startsWith("#") || /^(?:mailto|tel|javascript|data):/i.test(href)) continue;
		let url;
		try {
			url = new URL(href, base);
		} catch {
			continue;
		}
		if (url.protocol !== "https:" && url.protocol !== "http:") continue;
		const text = toText(match[2]).replace(/\s+/g, " ").slice(0, 300);
		links.push({ url: url.href, text });
	}
	return links;
}

// The page's og:image as an absolute https address, or null: kept only as the story's link preview on the owner's pages
// (models/BriefingRun.js previewImage), never put in an issue. The owner's browser loads it, so a page can't use it to point that
// browser into a private network (its router, localhost): such an address, or a port, is no preview.
export function previewImageOf(head, base) {
	const tag = /<meta\b[^>]*property\s*=\s*["']og:image["'][^>]*>/i.exec(head)?.[0];
	const value = tag && attribute(tag, "content");
	if (!value) return null;
	try {
		const url = new URL(value, base);
		return url.protocol === "https:" && !url.port && !url.username && !url.password && !getPrivateHostProblem(url) && url.href.length <= 1000 && !/[\s"'<>]/.test(url.href) ? url.href : null;
	} catch {
		return null;
	}
}

// All of a page's text, menus, tables and footers too, uncut: where the claim check looks for a figure (lib/claim-check-run.js).
export function fullPageText(html) {
	const source = String(html ?? "");
	return toText(dropElements(innerOf(source, "body") ?? source, ["script", "style", "noscript", "svg", "template"]));
}

// { title, text, links, canonical, publishedAt, image }. The text is the page's story (storyHtml) under its headline, with menus,
// headers, footers, forms and scripts left out, cut at MAX_READABLE_CHARS. The headline is often in a <header> that is left out,
// and its figures are as much on the page as any in the story.
export function readablePage(html, base) {
	const source = String(html ?? "");
	const head = innerOf(source, "head") ?? source.slice(0, 20_000);
	const ogTitle = /<meta\b[^>]*property\s*=\s*["']og:title["'][^>]*>/i.exec(head)?.[0];
	const titleTag = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(head)?.[1];
	const title = toText((ogTitle && attribute(ogTitle, "content")) || titleTag || "").replace(/\s+/g, " ").slice(0, 300);
	const canonicalTag = /<link\b[^>]*rel\s*=\s*["']canonical["'][^>]*>/i.exec(head)?.[0];
	const publishedTag = /<meta\b[^>]*(?:property|name)\s*=\s*["'](?:article:published_time|date|pubdate)["'][^>]*>/i.exec(head)?.[0];
	// Without a meta tag: the article's own structured data, then a day in its address.
	const given = (publishedTag && attribute(publishedTag, "content")) || /"datePublished"\s*:\s*"([^"]{8,40})"/.exec(source)?.[1] || "";
	const published = new Date(/^\d{4}-\d\d-\d\d$/.test(given) ? `${given}T23:59:59Z` : given || dateFromUrl(base) || NaN);
	const body = dropElements(innerOf(source, "body") ?? source, DROPPED);
	const main = storyHtml(body);
	const story = toText(main);
	const headline = headlineOf(dropElements(innerOf(source, "body") ?? source, ["script", "style", "noscript", "svg", "template"]), title);
	// A section page says it is a site page, carries no article data and is mostly links: a list of stories, not one.
	const ogType = /<meta\b[^>]*property\s*=\s*["']og:type["'][^>]*>/i.exec(head)?.[0];
	const links = readLinks(main, base);
	const isArticle = (ogType && attribute(ogType, "content") === "article") || /"@type"\s*:\s*"[A-Za-z]*(?:Article|Posting|Report)"/.test(source);
	// Three or more entries, each under its own date, are a list too, however few links it has.
	const isList = !isArticle && ((Boolean(ogType && attribute(ogType, "content") === "website") && links.length >= LIST_LINKS) || new Set(story.match(DATE_LINE) ?? []).size >= LIST_DATES);
	let canonical = null;
	try {
		canonical = canonicalTag && attribute(canonicalTag, "href") ? new URL(attribute(canonicalTag, "href"), base).href : null;
	} catch {
		canonical = null;
	}
	return {
		title,
		text: (headline && !looseText(story).includes(looseText(headline)) ? `${headline}\n${story}` : story).slice(0, MAX_READABLE_CHARS),
		links,
		isList,
		allLinks: readLinks(dropElements(innerOf(source, "body") ?? source, ["script", "style", "noscript", "svg", "template"]), base),
		canonical,
		publishedAt: Number.isFinite(published.getTime()) ? published.toISOString() : null,
		image: previewImageOf(head, base),
	};
}
