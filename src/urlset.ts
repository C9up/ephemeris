/**
 * The `<url>` element of one page, and the `<urlset>` around them. Internal to
 * the sitemap modules: `sitemap.ts` puts them together.
 *
 * The XML follows the sitemaps.org protocol 0.9, with Google's extensions in
 * `url-extensions.ts`. Every value is checked (`sitemap-values.ts`): the page
 * on the site's origin, text escaped, the protocol's values only.
 *
 * Nothing here imports from `node:`: the same code writes a sitemap in a
 * server, a Worker or a build script.
 */

import { E_EPHEMERIS_INVALID_VALUE } from "./errors.js";
import { siteUrl, w3cDatetime } from "./sitemap-values.js";
import {
	type Alternate,
	alternatesXml,
	imagesXml,
	NS_IMAGE,
	NS_VIDEO,
	NS_XHTML,
	type SitemapImage,
	type SitemapVideo,
	videosXml,
} from "./url-extensions.js";
import { xmlText } from "./xml.js";

/** How often a page changes, as the protocol names it. Search engines take it as a hint at most. */
export type ChangeFrequency =
	| "always"
	| "hourly"
	| "daily"
	| "weekly"
	| "monthly"
	| "yearly"
	| "never";

const CHANGE_FREQUENCIES: ReadonlySet<string> = new Set([
	"always",
	"hourly",
	"daily",
	"weekly",
	"monthly",
	"yearly",
	"never",
]);

/** One page of the sitemap. */
export interface SitemapEntry {
	/** The page's URL: absolute on the site's origin, or a path resolved against it. */
	loc: string;
	/** When the page last changed: a `Date`, or a W3C Datetime string (`2026-11-28`, `2026-11-28T09:30:00Z`). */
	lastmod?: Date | string;
	changefreq?: ChangeFrequency;
	/** From 0 to 1, with one decimal at most. Google ignores it; other engines may not. */
	priority?: number;
	/** Every version of the page in another language, and this one too (`languageVariants` builds them). */
	alternates?: readonly Alternate[];
	/** Its images: their URLs, or `{ loc }`. At most 1,000. */
	images?: readonly (string | SitemapImage)[];
	/** Its videos. */
	videos?: readonly SitemapVideo[];
}

export interface SitemapOptions {
	/**
	 * The site's origin, `https://example.com`: every page of the sitemap must
	 * be on it, and a path is resolved against it. It comes from the
	 * application's configuration, never from a request's `Host` header.
	 */
	origin: string;
}

/** A page given as its URL alone, or with its details. */
export type SitemapInput = string | SitemapEntry;

/** One `<url>`, and the namespaces it uses. */
export interface UrlElement {
	xml: string;
	namespaces: number;
}

function isChangeFrequency(value: unknown): value is ChangeFrequency {
	return typeof value === "string" && CHANGE_FREQUENCIES.has(value);
}

/** `priority` with its one decimal, `0.5`. */
function priorityText(value: unknown, what: string): string {
	if (
		typeof value !== "number" ||
		!Number.isFinite(value) ||
		value < 0 ||
		value > 1
	) {
		throw new E_EPHEMERIS_INVALID_VALUE([
			what,
			`must be a number from 0 to 1, not ${JSON.stringify(value)}`,
		]);
	}
	const tenths = Math.round(value * 10);
	if (Math.abs(value * 10 - tenths) > 1e-9) {
		throw new E_EPHEMERIS_INVALID_VALUE([
			what,
			`has more than one decimal (${value}); the protocol writes 0.0 to 1.0`,
		]);
	}
	return (tenths / 10).toFixed(1);
}

/** The `<url>` element of one page, `where` naming it in an error (`entries[3]`). */
export function urlElement(
	input: SitemapInput,
	origin: URL,
	where: string,
): UrlElement {
	const entry: SitemapEntry =
		typeof input === "string" ? { loc: input } : input;
	if (typeof entry !== "object" || entry === null) {
		throw new E_EPHEMERIS_INVALID_VALUE([
			where,
			"must be a URL or an object with loc",
		]);
	}
	const loc = siteUrl(entry.loc, origin, `${where}.loc`);
	const parts = [`<url><loc>${xmlText(loc, `${where}.loc`)}</loc>`];
	let namespaces = 0;
	if (entry.lastmod !== undefined) {
		parts.push(
			`<lastmod>${w3cDatetime(entry.lastmod, `${where}.lastmod`)}</lastmod>`,
		);
	}
	if (entry.changefreq !== undefined) {
		if (!isChangeFrequency(entry.changefreq)) {
			throw new E_EPHEMERIS_INVALID_VALUE([
				`${where}.changefreq`,
				`must be one of ${[...CHANGE_FREQUENCIES].join(", ")}, not ${JSON.stringify(entry.changefreq)}`,
			]);
		}
		parts.push(`<changefreq>${entry.changefreq}</changefreq>`);
	}
	if (entry.priority !== undefined) {
		parts.push(
			`<priority>${priorityText(entry.priority, `${where}.priority`)}</priority>`,
		);
	}
	if (entry.alternates !== undefined) {
		const xml = alternatesXml(entry.alternates, origin, `${where}.alternates`);
		if (xml !== "") namespaces |= NS_XHTML;
		parts.push(xml);
	}
	if (entry.images !== undefined) {
		const xml = imagesXml(entry.images, origin, `${where}.images`);
		if (xml !== "") namespaces |= NS_IMAGE;
		parts.push(xml);
	}
	if (entry.videos !== undefined) {
		const xml = videosXml(
			entry.videos,
			new URL(loc),
			origin,
			`${where}.videos`,
		);
		if (xml !== "") namespaces |= NS_VIDEO;
		parts.push(xml);
	}
	parts.push("</url>\n");
	return { xml: parts.join(""), namespaces };
}

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>\n';
const URLSET_CLOSE = "</urlset>\n";

/**
 * The document's head, up to the opening `<urlset>`, declaring the
 * namespaces `namespaces` names and no other.
 */
export function urlsetOpen(namespaces: number): string {
	let attributes = 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"';
	if (namespaces & NS_XHTML) {
		attributes += ' xmlns:xhtml="http://www.w3.org/1999/xhtml"';
	}
	if (namespaces & NS_IMAGE) {
		attributes +=
			' xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"';
	}
	if (namespaces & NS_VIDEO) {
		attributes +=
			' xmlns:video="http://www.google.com/schemas/sitemap-video/1.1"';
	}
	return `${XML_DECLARATION}<urlset ${attributes}>\n`;
}

/** The closing `</urlset>`. */
export function urlsetClose(): string {
	return URLSET_CLOSE;
}
