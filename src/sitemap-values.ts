/**
 * The values a sitemap holds, checked: the site's origin, a URL, a date.
 * Internal to the sitemap modules; not a public entry point.
 *
 * What goes in a sitemap often comes from a database — a slug, a date — so
 * nothing is written as given. A URL is parsed and written as the URL
 * standard serializes it; a date is a W3C Datetime or a `Date`.
 */

import { E_EPHEMERIS_INVALID_DATE, E_EPHEMERIS_INVALID_URL } from "./errors.js";
import { checkXmlCharacters } from "./xml.js";

/** The most URLs one sitemap may list (sitemaps.org). */
export const MAX_SITEMAP_URLS = 50_000;

/** The most bytes one sitemap may weigh, uncompressed (sitemaps.org: 50 MB). */
export const MAX_SITEMAP_BYTES = 52_428_800;

/** The longest URL a sitemap may hold (sitemaps.org: less than 2,048 characters). */
export const MAX_URL_LENGTH = 2048;

/** The site's origin, checked once for the whole sitemap. */
export function parseOrigin(origin: string): URL {
	let url: URL;
	try {
		url = new URL(origin);
	} catch (cause) {
		throw new E_EPHEMERIS_INVALID_URL(
			[`origin ${JSON.stringify(origin)}`, "is not an absolute URL"],
			{ cause },
		);
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		throw new E_EPHEMERIS_INVALID_URL([
			`origin ${JSON.stringify(origin)}`,
			"must be an http or https URL",
		]);
	}
	if (
		url.username !== "" ||
		url.password !== "" ||
		url.pathname !== "/" ||
		url.search !== "" ||
		url.hash !== ""
	) {
		throw new E_EPHEMERIS_INVALID_URL([
			`origin ${JSON.stringify(origin)}`,
			"must be a scheme, a host and an optional port, with no path, query or credentials",
		]);
	}
	return url;
}

/** A C0 or C1 control character, or DEL. */
function hasControlCharacter(value: string): boolean {
	for (const char of value) {
		const code = char.codePointAt(0) ?? 0;
		if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
	}
	return false;
}

/**
 * An http or https URL, resolved against the site's origin and serialized as
 * the URL standard writes it (percent-encoded, host in punycode), on any host.
 * For what a page points to: an image on a CDN, a translation on another
 * domain.
 *
 * A control character is refused before parsing: the URL parser would drop a
 * tab or a line feed and percent-encode the rest, and the sitemap would then
 * name a URL the caller never gave.
 */
export function absoluteUrl(value: string, origin: URL, what: string): URL {
	if (typeof value !== "string" || value === "") {
		throw new E_EPHEMERIS_INVALID_URL([what, "must be a non-empty string"]);
	}
	checkXmlCharacters(value, what);
	if (hasControlCharacter(value)) {
		throw new E_EPHEMERIS_INVALID_URL([
			what,
			"contains a control character, which a URL cannot hold",
		]);
	}
	let url: URL;
	try {
		url = new URL(value, origin);
	} catch (cause) {
		throw new E_EPHEMERIS_INVALID_URL(
			[what, `${JSON.stringify(value)} is not a URL`],
			{ cause },
		);
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		throw new E_EPHEMERIS_INVALID_URL([
			what,
			`${JSON.stringify(url.href)} is not an http or https URL`,
		]);
	}
	if (url.username !== "" || url.password !== "") {
		throw new E_EPHEMERIS_INVALID_URL([what, "must not carry credentials"]);
	}
	if (url.href.length > MAX_URL_LENGTH) {
		throw new E_EPHEMERIS_INVALID_URL([
			what,
			`is ${url.href.length} characters, more than ${MAX_URL_LENGTH}`,
		]);
	}
	return url;
}

/**
 * A page URL of the site: `absoluteUrl`, on the site's origin.
 *
 * Search engines only trust a sitemap for its own host. A URL of another host
 * in it is ignored at best; written by an open redirect or a forged slug, it
 * is a way to vouch for someone else's pages.
 */
export function siteUrl(value: string, origin: URL, what: string): string {
	const url = absoluteUrl(value, origin, what);
	if (url.origin !== origin.origin) {
		throw new E_EPHEMERIS_INVALID_URL([
			what,
			`${JSON.stringify(url.href)} is not on the site's origin ${origin.origin}`,
		]);
	}
	return url.href;
}

/** W3C Datetime, the profile of ISO 8601 the protocol names: a year, a month, a day, then minutes, seconds and a fraction, with a time zone. */
const W3C_DATETIME =
	/^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-](\d{2}):(\d{2})))?)?)?$/;

function daysInMonth(year: number, month: number): number {
	// setUTCFullYear, not Date.UTC: the latter reads years 0 to 99 as 1900s.
	const date = new Date(0);
	date.setUTCFullYear(year, month, 0);
	return date.getUTCDate();
}

/** `lastmod` as the protocol writes it. */
export function w3cDatetime(value: Date | string, what: string): string {
	if (value instanceof Date) {
		if (Number.isNaN(value.getTime())) {
			throw new E_EPHEMERIS_INVALID_DATE([what, "an invalid Date"]);
		}
		// Past year 9999 or before year 0, `toISOString` writes an expanded
		// year (`+010000`, `-000001`) the W3C profile does not allow.
		const year = value.getUTCFullYear();
		if (year < 0 || year > 9999) {
			throw new E_EPHEMERIS_INVALID_DATE([
				what,
				`${value.toISOString()} (a W3C Datetime year has four digits)`,
			]);
		}
		return value.toISOString();
	}
	if (typeof value !== "string") {
		throw new E_EPHEMERIS_INVALID_DATE([what, JSON.stringify(value)]);
	}
	const match = W3C_DATETIME.exec(value);
	if (!match) throw new E_EPHEMERIS_INVALID_DATE([what, JSON.stringify(value)]);
	const [
		,
		year,
		month,
		day,
		hours,
		minutes,
		seconds,
		,
		zoneHours,
		zoneMinutes,
	] = match;
	const ranges: [string | undefined, number, number][] = [
		[month, 1, 12],
		[hours, 0, 23],
		[minutes, 0, 59],
		[seconds, 0, 59],
		[zoneHours, 0, 23],
		[zoneMinutes, 0, 59],
	];
	for (const [field, low, high] of ranges) {
		if (field !== undefined && (Number(field) < low || Number(field) > high)) {
			throw new E_EPHEMERIS_INVALID_DATE([what, JSON.stringify(value)]);
		}
	}
	if (
		day !== undefined &&
		(Number(day) < 1 || Number(day) > daysInMonth(Number(year), Number(month)))
	) {
		throw new E_EPHEMERIS_INVALID_DATE([what, JSON.stringify(value)]);
	}
	return value;
}

const encoder = new TextEncoder();

/** The size of `text` once written as UTF-8. */
export function byteLength(text: string): number {
	return encoder.encode(text).length;
}
