/**
 * The extensions a `<url>` may carry, as Google reads them: the page's
 * translations (`xhtml:link`), its images (`image:image`) and its videos
 * (`video:video`). Internal to the sitemap modules.
 *
 * Read on Google Search Central on 2026-11-28 (the pages show no date):
 * - localized versions, sitemap method:
 *   https://developers.google.com/search/docs/specialty/international/localized-versions
 * - image sitemaps:
 *   https://developers.google.com/search/docs/crawling-indexing/sitemaps/image-sitemaps
 * - video sitemaps:
 *   https://developers.google.com/search/docs/crawling-indexing/sitemaps/video-sitemaps
 * and, for the order and the bounds of the video tags, Google's schema
 * http://www.google.com/schemas/sitemap-video/1.1/sitemap-video.xsd.
 *
 * Tags Google retired in 2022 are not offered: image caption, title,
 * geo_location and license; video category, gallery_loc, price, tvshow, and
 * the player's autoplay and allow_embed attributes.
 *
 * A translation, an image or a video may live on another host (a CDN, the
 * site's domain for another country): their URLs are absolute http(s) URLs,
 * checked like a page's, but not held to the site's origin.
 */

import {
	E_EPHEMERIS_INVALID_DATE,
	E_EPHEMERIS_INVALID_URL,
	E_EPHEMERIS_INVALID_VALUE,
	E_EPHEMERIS_TOO_LONG,
} from "./errors.js";
import { absoluteUrl, w3cDatetime } from "./sitemap-values.js";
import type { SitemapEntry as SitemapEntryFields } from "./urlset.js";
import { xmlText } from "./xml.js";

/** The namespaces an element uses, so a document declares only those. */
export const NS_XHTML = 1;
export const NS_IMAGE = 2;
export const NS_VIDEO = 4;
export const NS_ALL = NS_XHTML | NS_IMAGE | NS_VIDEO;

/** One version of a page: its language, and where it is. */
export interface Alternate {
	/**
	 * An ISO 639-1 language, optionally an ISO 15924 script and an ISO 3166-1
	 * region (`de`, `de-CH`, `zh-Hant`, `zh-Hans-US`), or `x-default` for the
	 * page shown when no language matches.
	 */
	hreflang: string;
	/** Its URL: absolute, or a path resolved against the site's origin. */
	href: string;
}

/** An image of the page. Google reads its location only. */
export interface SitemapImage {
	loc: string;
}

/** Whether the listed countries or platforms are the only allowed, or the excluded ones. */
export type Relationship = "allow" | "deny";

/** Where a video plays. */
export type VideoPlatform = "web" | "mobile" | "tv";

/** A video of the page, with the tags Google still reads. */
export interface SitemapVideo {
	/** Its thumbnail. */
	thumbnailLoc: string;
	/** At most 100 characters (Google's schema). */
	title: string;
	/** At most 2,048 characters. */
	description: string;
	/** The video file. This or `playerLoc` is required; neither may be the page's own URL. */
	contentLoc?: string;
	/** A player for the video. */
	playerLoc?: string;
	/** In seconds, from 1 to 28,800 (8 hours). */
	duration?: number;
	/** After this date the video is no longer available: a `Date`, `YYYY-MM-DD`, or a date-time with seconds and a time zone. */
	expirationDate?: Date | string;
	/** From 0 to 5. */
	rating?: number;
	/** How many times it was viewed. */
	viewCount?: number;
	/** When it was first published; same forms as `expirationDate`. */
	publicationDate?: Date | string;
	/** At most 32. */
	tags?: readonly string[];
	/** `false`: shown only when SafeSearch is off. */
	familyFriendly?: boolean;
	/** The countries, as ISO 3166-1 alpha-2 codes, the video is or is not shown in. */
	restriction?: { relationship: Relationship; countries: readonly string[] };
	requiresSubscription?: boolean;
	/** At most 255 characters; `info`, a page about the uploader, on the same host as the page. */
	uploader?: { name: string; info?: string };
	platform?: {
		relationship: Relationship;
		platforms: readonly VideoPlatform[];
	};
	live?: boolean;
}

/** The most `xhtml:link` one page may carry. Google states no limit: this one bounds what one entry can add. */
export const MAX_ALTERNATES = 100;

/** The most images one page may list (Google). */
export const MAX_IMAGES = 1000;

/** The most tags one video may have (Google). */
export const MAX_VIDEO_TAGS = 32;

/** The most videos one page may list. Google states no limit: this one bounds what one entry can add. */
export const MAX_VIDEOS = 100;

/** The longest video tag. Google states no limit: this one bounds it like the uploader's name. */
const MAX_VIDEO_TAG_LENGTH = 255;

/** The most countries a restriction lists: more than there are ISO 3166-1 codes. */
const MAX_COUNTRIES = 300;

const MAX_VIDEO_TITLE = 100;
const MAX_VIDEO_DESCRIPTION = 2048;
const MAX_UPLOADER = 255;
const MAX_DURATION = 28_800;

/** Language, then an optional script, then an optional region (Google's form of BCP 47). */
const HREFLANG = /^[a-z]{2}(?:-[a-z]{4})?(?:-[a-z]{2})?$/i;

const PLATFORMS: ReadonlySet<string> = new Set(["web", "mobile", "tv"]);

/** `de-ch` → `de-CH`, `zh-hant` → `zh-Hant`: the case each part is conventionally written in. */
function canonicalHreflang(value: string): string {
	if (value.toLowerCase() === "x-default") return "x-default";
	return value
		.split("-")
		.map((part, index) => {
			if (index === 0) return part.toLowerCase();
			if (part.length === 4) {
				return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
			}
			return part.toUpperCase();
		})
		.join("-");
}

function checkList<T>(value: unknown, max: number, what: string): readonly T[] {
	if (!Array.isArray(value)) {
		throw new E_EPHEMERIS_INVALID_VALUE([what, "must be an array"]);
	}
	if (value.length > max) {
		throw new E_EPHEMERIS_INVALID_VALUE([
			what,
			`holds ${value.length} items, more than ${max}`,
		]);
	}
	return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The `<xhtml:link>` of each version of the page. */
export function alternatesXml(
	value: unknown,
	origin: URL,
	what: string,
): string {
	const seen = new Set<string>();
	let xml = "";
	checkList<unknown>(value, MAX_ALTERNATES, what).forEach((item, index) => {
		const at = `${what}[${index}]`;
		if (!isRecord(item) || typeof item.hreflang !== "string") {
			throw new E_EPHEMERIS_INVALID_VALUE([at, "must be { hreflang, href }"]);
		}
		const lang = item.hreflang;
		if (lang.toLowerCase() !== "x-default" && !HREFLANG.test(lang)) {
			throw new E_EPHEMERIS_INVALID_VALUE([
				`${at}.hreflang`,
				`must be a language, optionally with a script and a region (de, de-CH, zh-Hant), or x-default, not ${JSON.stringify(lang)}`,
			]);
		}
		const hreflang = canonicalHreflang(lang);
		if (seen.has(hreflang)) {
			throw new E_EPHEMERIS_INVALID_VALUE([
				`${at}.hreflang`,
				`${hreflang} is given twice`,
			]);
		}
		seen.add(hreflang);
		const href = absoluteUrl(
			stringOf(item.href, `${at}.href`),
			origin,
			`${at}.href`,
		);
		xml += `<xhtml:link rel="alternate" hreflang="${hreflang}" href="${xmlText(href.href, `${at}.href`)}"/>`;
	});
	return xml;
}

function stringOf(value: unknown, what: string): string {
	if (typeof value !== "string") {
		throw new E_EPHEMERIS_INVALID_URL([what, "must be a non-empty string"]);
	}
	return value;
}

/** The `<image:image>` of each image of the page. */
export function imagesXml(value: unknown, origin: URL, what: string): string {
	let xml = "";
	checkList<unknown>(value, MAX_IMAGES, what).forEach((item, index) => {
		const at = `${what}[${index}]`;
		const loc =
			typeof item === "string" ? item : isRecord(item) ? item.loc : undefined;
		const url = absoluteUrl(stringOf(loc, `${at}.loc`), origin, `${at}.loc`);
		xml += `<image:image><image:loc>${xmlText(url.href, `${at}.loc`)}</image:loc></image:image>`;
	});
	return xml;
}

function text(value: unknown, max: number, what: string): string {
	if (typeof value !== "string" || value.trim() === "") {
		throw new E_EPHEMERIS_INVALID_VALUE([what, "must be a non-empty string"]);
	}
	if (value.length > max) {
		throw new E_EPHEMERIS_TOO_LONG([what, value.length, max]);
	}
	return xmlText(value, what);
}

function yesNo(value: unknown, what: string): string {
	if (typeof value !== "boolean") {
		throw new E_EPHEMERIS_INVALID_VALUE([what, "must be true or false"]);
	}
	return value ? "yes" : "no";
}

function integer(
	value: unknown,
	low: number,
	high: number,
	what: string,
): string {
	if (
		typeof value !== "number" ||
		!Number.isSafeInteger(value) ||
		value < low ||
		value > high
	) {
		throw new E_EPHEMERIS_INVALID_VALUE([
			what,
			`must be an integer from ${low} to ${high}, not ${JSON.stringify(value)}`,
		]);
	}
	return String(value);
}

/** A date Google's video schema takes: `xsd:date` or `xsd:dateTime` with seconds and a time zone. */
const VIDEO_DATE =
	/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/;

function videoDate(value: unknown, what: string): string {
	if (!(value instanceof Date) && typeof value !== "string") {
		throw new E_EPHEMERIS_INVALID_DATE([what, JSON.stringify(value)]);
	}
	const written = w3cDatetime(value, what);
	if (!VIDEO_DATE.test(written)) {
		throw new E_EPHEMERIS_INVALID_DATE([
			what,
			`${JSON.stringify(written)} (a video date is YYYY-MM-DD, or a date-time with seconds and a time zone)`,
		]);
	}
	return written;
}

function relationship(value: unknown, what: string): Relationship {
	if (value !== "allow" && value !== "deny") {
		throw new E_EPHEMERIS_INVALID_VALUE([
			what,
			`must be "allow" or "deny", not ${JSON.stringify(value)}`,
		]);
	}
	return value;
}

/** The space-separated list of a restriction or a platform, each item checked once. */
function spaced(
	values: unknown,
	check: (item: unknown, at: string) => string,
	what: string,
): string {
	const items = checkList<unknown>(values, MAX_COUNTRIES, what);
	if (items.length === 0) {
		throw new E_EPHEMERIS_INVALID_VALUE([what, "must not be empty"]);
	}
	const written = items.map((item, index) => check(item, `${what}[${index}]`));
	if (new Set(written).size !== written.length) {
		throw new E_EPHEMERIS_INVALID_VALUE([what, "lists an item twice"]);
	}
	return written.join(" ");
}

function country(item: unknown, at: string): string {
	if (typeof item !== "string" || !/^[a-z]{2}$/i.test(item)) {
		throw new E_EPHEMERIS_INVALID_VALUE([
			at,
			`must be an ISO 3166-1 alpha-2 country code, not ${JSON.stringify(item)}`,
		]);
	}
	return item.toUpperCase();
}

function platform(item: unknown, at: string): string {
	if (typeof item !== "string" || !PLATFORMS.has(item)) {
		throw new E_EPHEMERIS_INVALID_VALUE([
			at,
			`must be web, mobile or tv, not ${JSON.stringify(item)}`,
		]);
	}
	return item;
}

/** One `<video:video>`, its tags in the order Google's schema sets. */
function videoXml(item: unknown, page: URL, origin: URL, at: string): string {
	if (!isRecord(item)) {
		throw new E_EPHEMERIS_INVALID_VALUE([at, "must be an object"]);
	}
	const url = (key: string): string => {
		const parsed = absoluteUrl(
			stringOf(item[key], `${at}.${key}`),
			origin,
			`${at}.${key}`,
		);
		return xmlText(parsed.href, `${at}.${key}`);
	};
	if (item.contentLoc === undefined && item.playerLoc === undefined) {
		throw new E_EPHEMERIS_INVALID_VALUE([at, "needs contentLoc or playerLoc"]);
	}
	const parts = [
		`<video:thumbnail_loc>${url("thumbnailLoc")}</video:thumbnail_loc>`,
		`<video:title>${text(item.title, MAX_VIDEO_TITLE, `${at}.title`)}</video:title>`,
		`<video:description>${text(item.description, MAX_VIDEO_DESCRIPTION, `${at}.description`)}</video:description>`,
	];
	for (const [key, tag] of [
		["contentLoc", "content_loc"],
		["playerLoc", "player_loc"],
	] satisfies [string, string][]) {
		if (item[key] === undefined) continue;
		const written = url(key);
		if (written === xmlText(page.href, `${at}.${key}`)) {
			throw new E_EPHEMERIS_INVALID_URL([
				`${at}.${key}`,
				"must not be the page's own URL",
			]);
		}
		parts.push(`<video:${tag}>${written}</video:${tag}>`);
	}
	if (item.duration !== undefined) {
		parts.push(
			`<video:duration>${integer(item.duration, 1, MAX_DURATION, `${at}.duration`)}</video:duration>`,
		);
	}
	if (item.expirationDate !== undefined) {
		parts.push(
			`<video:expiration_date>${videoDate(item.expirationDate, `${at}.expirationDate`)}</video:expiration_date>`,
		);
	}
	if (item.rating !== undefined) {
		const rating = item.rating;
		if (
			typeof rating !== "number" ||
			!Number.isFinite(rating) ||
			rating < 0 ||
			rating > 5
		) {
			throw new E_EPHEMERIS_INVALID_VALUE([
				`${at}.rating`,
				`must be a number from 0 to 5, not ${JSON.stringify(rating)}`,
			]);
		}
		parts.push(`<video:rating>${rating}</video:rating>`);
	}
	if (item.viewCount !== undefined) {
		parts.push(
			`<video:view_count>${integer(item.viewCount, 0, Number.MAX_SAFE_INTEGER, `${at}.viewCount`)}</video:view_count>`,
		);
	}
	if (item.publicationDate !== undefined) {
		parts.push(
			`<video:publication_date>${videoDate(item.publicationDate, `${at}.publicationDate`)}</video:publication_date>`,
		);
	}
	if (item.tags !== undefined) {
		checkList<unknown>(item.tags, MAX_VIDEO_TAGS, `${at}.tags`).forEach(
			(tag, index) => {
				parts.push(
					`<video:tag>${text(tag, MAX_VIDEO_TAG_LENGTH, `${at}.tags[${index}]`)}</video:tag>`,
				);
			},
		);
	}
	if (item.familyFriendly !== undefined) {
		parts.push(
			`<video:family_friendly>${yesNo(item.familyFriendly, `${at}.familyFriendly`)}</video:family_friendly>`,
		);
	}
	if (item.restriction !== undefined) {
		const restriction = item.restriction;
		if (!isRecord(restriction)) {
			throw new E_EPHEMERIS_INVALID_VALUE([
				`${at}.restriction`,
				"must be { relationship, countries }",
			]);
		}
		const rel = relationship(
			restriction.relationship,
			`${at}.restriction.relationship`,
		);
		const countries = spaced(
			restriction.countries,
			country,
			`${at}.restriction.countries`,
		);
		parts.push(
			`<video:restriction relationship="${rel}">${countries}</video:restriction>`,
		);
	}
	if (item.requiresSubscription !== undefined) {
		parts.push(
			`<video:requires_subscription>${yesNo(item.requiresSubscription, `${at}.requiresSubscription`)}</video:requires_subscription>`,
		);
	}
	if (item.uploader !== undefined) {
		const uploader = item.uploader;
		if (!isRecord(uploader)) {
			throw new E_EPHEMERIS_INVALID_VALUE([
				`${at}.uploader`,
				"must be { name, info? }",
			]);
		}
		const name = text(uploader.name, MAX_UPLOADER, `${at}.uploader.name`);
		let info = "";
		if (uploader.info !== undefined) {
			const parsed = absoluteUrl(
				stringOf(uploader.info, `${at}.uploader.info`),
				origin,
				`${at}.uploader.info`,
			);
			if (parsed.hostname !== page.hostname) {
				throw new E_EPHEMERIS_INVALID_URL([
					`${at}.uploader.info`,
					`must be on the page's host ${page.hostname} (Google)`,
				]);
			}
			info = ` info="${xmlText(parsed.href, `${at}.uploader.info`)}"`;
		}
		parts.push(`<video:uploader${info}>${name}</video:uploader>`);
	}
	if (item.platform !== undefined) {
		const value = item.platform;
		if (!isRecord(value)) {
			throw new E_EPHEMERIS_INVALID_VALUE([
				`${at}.platform`,
				"must be { relationship, platforms }",
			]);
		}
		const rel = relationship(value.relationship, `${at}.platform.relationship`);
		const platforms = spaced(
			value.platforms,
			platform,
			`${at}.platform.platforms`,
		);
		parts.push(
			`<video:platform relationship="${rel}">${platforms}</video:platform>`,
		);
	}
	if (item.live !== undefined) {
		parts.push(`<video:live>${yesNo(item.live, `${at}.live`)}</video:live>`);
	}
	return `<video:video>${parts.join("")}</video:video>`;
}

/** The `<video:video>` of each video of the page. */
export function videosXml(
	value: unknown,
	page: URL,
	origin: URL,
	what: string,
): string {
	return checkList<unknown>(value, MAX_VIDEOS, what)
		.map((item, index) => videoXml(item, page, origin, `${what}[${index}]`))
		.join("");
}

/**
 * The entries of one page published in several languages: one per distinct
 * URL, each listing every version, itself included, as Google asks.
 *
 * ```ts
 * sitemap(languageVariants([
 *   { hreflang: 'en', href: '/en/pricing' },
 *   { hreflang: 'fr', href: '/fr/tarifs' },
 *   { hreflang: 'x-default', href: '/en/pricing' },
 * ], { lastmod: '2026-11-28' }), { origin })
 * ```
 *
 * When the versions span several domains, give `origin`: only the entries on
 * it are returned, for that site's sitemap, each still listing every version.
 */
export function languageVariants(
	variants: readonly Alternate[],
	details: Omit<SitemapEntryFields, "loc" | "alternates"> = {},
	origin?: string,
): SitemapEntryFields[] {
	const seen = new Set<string>();
	const entries: SitemapEntryFields[] = [];
	for (const variant of variants) {
		if (seen.has(variant.href)) continue;
		seen.add(variant.href);
		if (origin !== undefined && !onOrigin(variant.href, origin)) continue;
		entries.push({ ...details, loc: variant.href, alternates: variants });
	}
	return entries;
}

/** Whether `href`, resolved against `origin`, is on it. */
function onOrigin(href: string, origin: string): boolean {
	try {
		return new URL(href, origin).origin === new URL(origin).origin;
	} catch {
		return false;
	}
}
