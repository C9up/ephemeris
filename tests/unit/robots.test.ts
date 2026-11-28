import { describe, expect, it } from "vitest";
import { errors } from "../../src/index.js";
import {
	disallowAll,
	MAX_ROBOTS_BYTES,
	type RobotsRule,
	robots,
} from "../../src/robots.js";

/** Input from outside the type system, as configuration read from a file would bring it. */
function untyped<T>(json: string): T {
	const value: T = JSON.parse(json);
	return value;
}

describe("ephemeris > robots > output", () => {
	it("writes one group per rule, then the sitemaps", () => {
		expect(
			robots({
				rules: [
					{
						userAgent: ["Googlebot", "Bingbot"],
						allow: ["/admin/public"],
						disallow: ["/admin", "/*.pdf$"],
					},
					{ userAgent: "*", disallow: ["/private/"] },
				],
				sitemaps: [
					"https://acme.example/sitemap.xml",
					"https://cdn.example/news.xml",
				],
			}),
		).toBe(
			[
				"User-agent: Googlebot",
				"User-agent: Bingbot",
				"Allow: /admin/public",
				"Disallow: /admin",
				"Disallow: /*.pdf$",
				"",
				"User-agent: *",
				"Disallow: /private/",
				"",
				"Sitemap: https://acme.example/sitemap.xml",
				"Sitemap: https://cdn.example/news.xml",
				"",
			].join("\n"),
		);
	});

	it("writes an empty Disallow, which opens the whole site", () => {
		expect(robots({ rules: [{ userAgent: "*", disallow: [""] }] })).toBe(
			"User-agent: *\nDisallow:\n",
		);
	});

	it("resolves a sitemap path against the origin, and writes nothing for nothing", () => {
		expect(
			robots({
				rules: [],
				sitemaps: ["/sitemap.xml"],
				origin: "https://acme.example",
			}),
		).toBe("Sitemap: https://acme.example/sitemap.xml\n");
		expect(robots({ rules: [] })).toBe("");
	});

	it("closes a site to every crawler", () => {
		expect(disallowAll()).toBe("User-agent: *\nDisallow: /\n");
	});

	it("keeps a non-ASCII path as written", () => {
		expect(
			robots({ rules: [{ userAgent: "*", disallow: ["/café"] }] }),
		).toContain("Disallow: /café");
	});
});

describe("ephemeris > robots > refusals", () => {
	it("refuses a value that would start a line of its own", () => {
		for (const disallow of [
			"/a\nAllow: /",
			"/a\r\nUser-agent: *",
			"/a\u0085",
			"/a\u0000",
		]) {
			expect(() =>
				robots({ rules: [{ userAgent: "*", disallow: [disallow] }] }),
			).toThrow(/a line break or a control character/);
		}
		expect(() =>
			robots({
				rules: [{ userAgent: "Googlebot\nDisallow: /", disallow: ["/"] }],
			}),
		).toThrow(errors.E_EPHEMERIS_INVALID_VALUE);
	});

	it("refuses a space, a comment and a lone surrogate in a path", () => {
		for (const [disallow, reason] of [
			["/a b", /a space/],
			["/a#b", /starts a comment/],
			["/a\uD800", /lone surrogate/],
		] satisfies [string, RegExp][]) {
			expect(() =>
				robots({ rules: [{ userAgent: "*", disallow: [disallow] }] }),
			).toThrow(reason);
		}
	});

	it('refuses a path that does not start with "/", and "$" before the end', () => {
		for (const allow of ["*.pdf", "admin", "", "/a$b"]) {
			expect(() =>
				robots({ rules: [{ userAgent: "*", allow: [allow] }] }),
			).toThrow(errors.E_EPHEMERIS_INVALID_VALUE);
		}
	});

	it("refuses a user agent that is not a product token", () => {
		for (const userAgent of ["Google bot", "bot/1.0", "360Spider", "", "**"]) {
			expect(() => robots({ rules: [{ userAgent, disallow: ["/"] }] })).toThrow(
				/product token/,
			);
		}
		expect(() =>
			robots({ rules: [{ userAgent: [], disallow: ["/"] }] }),
		).toThrow(/must name a crawler/);
	});

	it("refuses a group with no rule, and malformed groups", () => {
		expect(() => robots({ rules: [{ userAgent: "*" }] })).toThrow(
			/no allow or disallow/,
		);
		for (const json of [
			"[null]",
			'[{"userAgent":"*","disallow":"/"}]',
			'[{"userAgent":"*","disallow":[1]}]',
			'[{"userAgent":3,"disallow":["/"]}]',
		]) {
			expect(() => robots({ rules: untyped<RobotsRule[]>(json) })).toThrow(
				errors.E_EPHEMERIS_INVALID_VALUE,
			);
		}
		expect(() => robots(untyped('{"rules":{}}'))).toThrow(/must be an array/);
	});

	it("refuses a sitemap that is not an absolute http(s) URL", () => {
		for (const sitemap of [
			"/sitemap.xml",
			"ftp://acme.example/s.xml",
			"javascript:x",
		]) {
			expect(() => robots({ rules: [], sitemaps: [sitemap] })).toThrow(
				errors.E_EPHEMERIS_INVALID_URL,
			);
		}
		expect(() =>
			robots({ rules: [], sitemaps: ["https://acme.example/a\nAllow: /"] }),
		).toThrow(errors.E_EPHEMERIS_INVALID_URL);
		expect(() => robots({ rules: [], sitemaps: untyped("[1]") })).toThrow(
			errors.E_EPHEMERIS_INVALID_URL,
		);
	});

	it(`refuses a file past the ${MAX_ROBOTS_BYTES} bytes a crawler must read`, () => {
		const disallow = Array.from({ length: 30_000 }, (_, i) => `/section-${i}/`);
		expect(() => robots({ rules: [{ userAgent: "*", disallow }] })).toThrow(
			/more than the 512000 a crawler must read/,
		);
	});
});
