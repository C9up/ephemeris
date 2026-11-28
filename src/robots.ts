/**
 * `@c9up/ephemeris/robots`: the robots.txt of a site, as RFC 9309 writes it.
 *
 * Each line of a robots.txt is a rule, so a value that holds a line break
 * writes a rule of its own: a path read from configuration or a database
 * could open the whole site to every crawler, or close it. Every value is
 * checked against the RFC's grammar, and anything it does not allow is
 * refused, not escaped:
 *
 * - a user agent is a product token, letters, `_` and `-` only, or `*`;
 * - a path starts with `/` and holds no control character, space or `#`
 *   (which starts a comment); `*` matches any characters, and `$`, only at
 *   the end, anchors the match;
 * - a sitemap is an absolute http(s) URL, on any host.
 *
 * Read on 2026-11-28: RFC 9309 (https://www.rfc-editor.org/rfc/rfc9309.html)
 * and Google's robots.txt specification
 * (https://developers.google.com/search/docs/crawling-indexing/robots/robots_txt).
 *
 * `crawl-delay` is not offered: it is no part of RFC 9309 and Google ignores
 * it. Nothing here imports from `node:`.
 */

import {
	E_EPHEMERIS_INVALID_URL,
	E_EPHEMERIS_INVALID_VALUE,
} from "./errors.js";
import { absoluteUrl, byteLength, parseOrigin } from "./sitemap-values.js";

/** One group: the crawlers it is for, and what they may and may not fetch. */
export interface RobotsRule {
	/** A crawler's product token (`Googlebot`, `Bingbot`), several, or `*` for any crawler. */
	userAgent: string | readonly string[];
	/** Paths the crawlers may fetch, inside a disallowed one. */
	allow?: readonly string[];
	/** Paths the crawlers may not fetch. An empty string disallows nothing. */
	disallow?: readonly string[];
}

export interface RobotsOptions {
	/** The groups, in the order written. */
	rules: readonly RobotsRule[];
	/** The site's sitemaps: absolute URLs, or paths when `origin` is given. */
	sitemaps?: readonly string[];
	/** The site's origin, to resolve a sitemap given as a path. */
	origin?: string;
}

/** The size a crawler must read at least (RFC 9309); Google ignores what follows. */
export const MAX_ROBOTS_BYTES = 512_000;

/** RFC 9309's identifier: letters, `-` and `_`. */
const PRODUCT_TOKEN = /^[A-Za-z_-]+$/;

/** Whether `value` holds a character RFC 9309 keeps out of a value: a control character, a space or `#`. */
function forbiddenCharacter(value: string): string | undefined {
	for (const char of value) {
		const code = char.codePointAt(0) ?? 0;
		if (code <= 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
			return code === 0x20 ? "a space" : "a line break or a control character";
		}
		if (char === "#") return "#, which starts a comment";
		if (code >= 0xd800 && code <= 0xdfff) return "a lone surrogate";
	}
	return undefined;
}

function userAgent(value: unknown, what: string): string {
	if (
		typeof value !== "string" ||
		(value !== "*" && !PRODUCT_TOKEN.test(value))
	) {
		throw new E_EPHEMERIS_INVALID_VALUE([
			what,
			`must be a product token (letters, "_" and "-") or "*", not ${JSON.stringify(value)}`,
		]);
	}
	return value;
}

function path(value: unknown, what: string, emptyAllowed: boolean): string {
	if (typeof value !== "string") {
		throw new E_EPHEMERIS_INVALID_VALUE([what, "must be a string"]);
	}
	if (value === "" && emptyAllowed) return value;
	if (!value.startsWith("/")) {
		throw new E_EPHEMERIS_INVALID_VALUE([
			what,
			`must start with "/", not ${JSON.stringify(value)}`,
		]);
	}
	const bad = forbiddenCharacter(value);
	if (bad !== undefined) {
		throw new E_EPHEMERIS_INVALID_VALUE([
			what,
			`contains ${bad}, which would change what the file says`,
		]);
	}
	const dollar = value.indexOf("$");
	if (dollar !== -1 && dollar !== value.length - 1) {
		throw new E_EPHEMERIS_INVALID_VALUE([
			what,
			'uses "$" before its end; "$" anchors the end of a path, write a literal one as %24',
		]);
	}
	return value;
}

function list(value: unknown, what: string): readonly unknown[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) {
		throw new E_EPHEMERIS_INVALID_VALUE([what, "must be an array"]);
	}
	return value;
}

function groupLines(rule: unknown, what: string): string[] {
	if (typeof rule !== "object" || rule === null) {
		throw new E_EPHEMERIS_INVALID_VALUE([
			what,
			"must be { userAgent, allow?, disallow? }",
		]);
	}
	const fields: Partial<Record<keyof RobotsRule, unknown>> = rule;
	const agents =
		typeof fields.userAgent === "string"
			? [fields.userAgent]
			: list(fields.userAgent, `${what}.userAgent`);
	if (agents.length === 0) {
		throw new E_EPHEMERIS_INVALID_VALUE([
			`${what}.userAgent`,
			"must name a crawler, or *",
		]);
	}
	const lines = agents.map(
		(agent, i) => `User-agent: ${userAgent(agent, `${what}.userAgent[${i}]`)}`,
	);
	const allow = list(fields.allow, `${what}.allow`);
	const disallow = list(fields.disallow, `${what}.disallow`);
	if (allow.length === 0 && disallow.length === 0) {
		throw new E_EPHEMERIS_INVALID_VALUE([
			what,
			'has no allow or disallow; to open the whole site, disallow ""',
		]);
	}
	allow.forEach((value, i) => {
		lines.push(`Allow: ${path(value, `${what}.allow[${i}]`, false)}`);
	});
	disallow.forEach((value, i) => {
		const written = path(value, `${what}.disallow[${i}]`, true);
		lines.push(written === "" ? "Disallow:" : `Disallow: ${written}`);
	});
	return lines;
}

function sitemapLine(
	value: unknown,
	what: string,
	origin: URL | undefined,
): string {
	if (typeof value !== "string") {
		throw new E_EPHEMERIS_INVALID_URL([what, "must be a non-empty string"]);
	}
	let base = origin;
	if (base === undefined) {
		if (!URL.canParse(value)) {
			throw new E_EPHEMERIS_INVALID_URL([
				what,
				`${JSON.stringify(value)} is not an absolute URL; give origin to write a path`,
			]);
		}
		base = new URL(value);
	}
	return `Sitemap: ${absoluteUrl(value, base, what).href}`;
}

/** The robots.txt of `options`. */
export function robots(options: RobotsOptions): string {
	const origin =
		options.origin === undefined ? undefined : parseOrigin(options.origin);
	const groups = list(options.rules, "rules").map((rule, i) =>
		groupLines(rule, `rules[${i}]`).join("\n"),
	);
	const sitemaps = list(options.sitemaps, "sitemaps").map((value, i) =>
		sitemapLine(value, `sitemaps[${i}]`, origin),
	);
	const blocks = [...groups];
	if (sitemaps.length > 0) blocks.push(sitemaps.join("\n"));
	const text = blocks.length === 0 ? "" : `${blocks.join("\n\n")}\n`;
	const size = byteLength(text);
	if (size > MAX_ROBOTS_BYTES) {
		throw new E_EPHEMERIS_INVALID_VALUE([
			"robots.txt",
			`weighs ${size} bytes, more than the ${MAX_ROBOTS_BYTES} a crawler must read`,
		]);
	}
	return text;
}

/**
 * The robots.txt of a site no crawler should index: a staging or preview
 * deployment. It keeps crawlers out; it does not keep a page out of an index
 * that learns its URL elsewhere, which only `noindex` or authentication do.
 */
export function disallowAll(): string {
	return robots({ rules: [{ userAgent: "*", disallow: ["/"] }] });
}
