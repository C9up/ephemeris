import { describe, expect, it } from "vitest";
import { errors } from "../../src/index.js";
import {
	MAX_SITEMAP_BYTES,
	MAX_SITEMAP_URLS,
	MAX_URL_LENGTH,
	sitemap,
} from "../../src/sitemap.js";
import { xmlText } from "../../src/xml.js";

const origin = "https://acme.example";

describe("ephemeris > sitemap > output", () => {
	it("writes the urlset of the protocol, one url per entry", () => {
		const xml = sitemap(
			[
				"/",
				{
					loc: "https://acme.example/anvils",
					lastmod: "2026-11-28",
					changefreq: "weekly",
					priority: 0.8,
				},
				{
					loc: "/anvils/executive",
					lastmod: new Date(Date.UTC(2026, 10, 28, 9, 30)),
				},
			],
			{ origin },
		);
		expect(xml).toBe(
			[
				'<?xml version="1.0" encoding="UTF-8"?>',
				'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
				"<url><loc>https://acme.example/</loc></url>",
				"<url><loc>https://acme.example/anvils</loc><lastmod>2026-11-28</lastmod><changefreq>weekly</changefreq><priority>0.8</priority></url>",
				"<url><loc>https://acme.example/anvils/executive</loc><lastmod>2026-11-28T09:30:00.000Z</lastmod></url>",
				"</urlset>",
				"",
			].join("\n"),
		);
	});

	it("writes an empty urlset for no entries", () => {
		expect(sitemap([], { origin })).toContain("<urlset");
	});

	it("escapes what markup reads in a URL, and writes it as the URL standard serializes it", () => {
		// The URL standard leaves `'` as is in a path and `&` in a query: both
		// reach the XML and are written as entities.
		const xml = sitemap(["/o'brien?q=a&b='c'", "/café <x>"], { origin });
		expect(xml).toContain(
			"<loc>https://acme.example/o&apos;brien?q=a&amp;b=%27c%27</loc>",
		);
		expect(xml).toContain(
			"<loc>https://acme.example/caf%C3%A9%20%3Cx%3E</loc>",
		);
	});

	it("writes an internationalized host in punycode", () => {
		const xml = sitemap(["https://bücher.example/x"], {
			origin: "https://bücher.example",
		});
		expect(xml).toContain("<loc>https://xn--bcher-kva.example/x</loc>");
	});

	it("writes priority with one decimal", () => {
		expect(sitemap([{ loc: "/", priority: 1 }], { origin })).toContain(
			"<priority>1.0</priority>",
		);
		expect(sitemap([{ loc: "/", priority: 0 }], { origin })).toContain(
			"<priority>0.0</priority>",
		);
	});

	it("takes every W3C Datetime form", () => {
		for (const lastmod of [
			"2026",
			"2026-11",
			"2026-11-28",
			"2026-11-28T09:30Z",
			"2026-11-28T09:30:15+01:00",
			"2026-11-28T09:30:15.250-05:30",
			"2024-02-29",
		]) {
			expect(sitemap([{ loc: "/", lastmod }], { origin })).toContain(
				`<lastmod>${lastmod}</lastmod>`,
			);
		}
	});

	it("checks February 29 against the real year, 0000 to 0099 included", () => {
		for (const lastmod of ["0000-02-29", "0004-02-29"]) {
			expect(sitemap([{ loc: "/", lastmod }], { origin })).toContain(
				`<lastmod>${lastmod}</lastmod>`,
			);
		}
		expect(() =>
			sitemap([{ loc: "/", lastmod: "0100-02-29" }], { origin }),
		).toThrow(errors.E_EPHEMERIS_INVALID_DATE);
	});
});

describe("ephemeris > sitemap > refusals", () => {
	it("refuses a URL of another origin, protocol-relative ones included", () => {
		for (const loc of [
			"https://evil.example/",
			"//evil.example/x",
			"http://acme.example/",
			"https://acme.example:8443/",
			"https://sub.acme.example/",
		]) {
			expect(() => sitemap([loc], { origin })).toThrow(
				errors.E_EPHEMERIS_INVALID_URL,
			);
		}
	});

	it("names the entry in its error", () => {
		expect(() => sitemap(["/", "https://evil.example/"], { origin })).toThrow(
			/^entries\[1\]\.loc "https:\/\/evil\.example\/" is not on the site's origin https:\/\/acme\.example$/,
		);
	});

	it("refuses another scheme, credentials, and an empty loc", () => {
		for (const loc of [
			"javascript:alert(1)",
			"ftp://acme.example/",
			"https://user:pw@acme.example/",
			"",
		]) {
			expect(() => sitemap([loc], { origin })).toThrow(
				errors.E_EPHEMERIS_INVALID_URL,
			);
		}
		const noLoc = JSON.parse('[{"lastmod":"2026"}]');
		expect(() => sitemap(noLoc, { origin })).toThrow(
			errors.E_EPHEMERIS_INVALID_URL,
		);
	});

	it("refuses a control character instead of letting the URL parser drop it", () => {
		for (const loc of ["/a\nb", "/a\tb", "/a\u0085b", "/a\u007fb"]) {
			expect(() => sitemap([loc], { origin })).toThrow(
				errors.E_EPHEMERIS_INVALID_URL,
			);
		}
	});

	it("refuses a character XML cannot hold, naming its code point", () => {
		expect(() => sitemap(["/a\u0000b"], { origin })).toThrow(
			errors.E_EPHEMERIS_INVALID_CHARACTER,
		);
		expect(() => sitemap(["/a￾b"], { origin })).toThrow(
			/entries\[0\]\.loc contains U\+FFFE, which XML 1\.0 cannot hold/,
		);
		expect(() => sitemap(["/a\uD800b"], { origin })).toThrow(
			errors.E_EPHEMERIS_INVALID_CHARACTER,
		);
	});

	it(`refuses a URL longer than ${MAX_URL_LENGTH} characters`, () => {
		const path = `/${"a".repeat(MAX_URL_LENGTH - origin.length - 1)}`;
		expect(sitemap([path], { origin })).toContain(path);
		expect(() => sitemap([`${path}a`], { origin })).toThrow(/more than 2048/);
	});

	it("refuses an origin with a path, a query or credentials", () => {
		for (const bad of [
			"acme.example",
			"https://acme.example/shop",
			"https://acme.example/?a=1",
			"https://u@acme.example",
			"ftp://acme.example",
		]) {
			expect(() => sitemap(["/"], { origin: bad })).toThrow(
				errors.E_EPHEMERIS_INVALID_URL,
			);
		}
	});

	it("refuses a lastmod outside W3C Datetime", () => {
		for (const lastmod of [
			"yesterday",
			"2026-13",
			"2026-02-30",
			"2025-02-29",
			"2026-11-28T25:00Z",
			"2026-11-28T09:30",
			"2026-11-28 09:30Z",
			new Date(Number.NaN),
		]) {
			expect(() => sitemap([{ loc: "/", lastmod }], { origin })).toThrow(
				errors.E_EPHEMERIS_INVALID_DATE,
			);
		}
	});

	it("refuses a Date whose year W3C Datetime cannot write in four digits", () => {
		for (const year of [10000, -1]) {
			const lastmod = new Date(Date.UTC(year, 0, 1));
			expect(() => sitemap([{ loc: "/", lastmod }], { origin })).toThrow(
				errors.E_EPHEMERIS_INVALID_DATE,
			);
		}
		for (const year of [0, 9999]) {
			const lastmod = new Date(Date.UTC(2000, 0, 1));
			lastmod.setUTCFullYear(year);
			expect(sitemap([{ loc: "/", lastmod }], { origin })).toContain(
				`<lastmod>${lastmod.toISOString()}</lastmod>`,
			);
		}
	});

	it("refuses what the URL parser cannot read, and a lastmod that is no date", () => {
		expect(() => sitemap(["https://[::1/"], { origin })).toThrow(
			/is not a URL/,
		);
		const numeric = JSON.parse('{"loc":"/","lastmod":20261128}');
		expect(() => sitemap([numeric], { origin })).toThrow(
			errors.E_EPHEMERIS_INVALID_DATE,
		);
	});

	it("refuses a changefreq the protocol does not name", () => {
		const entry = JSON.parse('{"loc":"/","changefreq":"sometimes"}');
		expect(() => sitemap([entry], { origin })).toThrow(
			errors.E_EPHEMERIS_INVALID_VALUE,
		);
	});

	it("refuses a priority out of 0..1 or with more than one decimal", () => {
		for (const priority of [
			1.5,
			-0.1,
			0.25,
			Number.NaN,
			Number.POSITIVE_INFINITY,
		]) {
			expect(() => sitemap([{ loc: "/", priority }], { origin })).toThrow(
				errors.E_EPHEMERIS_INVALID_VALUE,
			);
		}
		const text = JSON.parse('{"loc":"/","priority":"0.5"}');
		expect(() => sitemap([text], { origin })).toThrow(
			errors.E_EPHEMERIS_INVALID_VALUE,
		);
	});

	it("refuses an entry that is neither a URL nor an object", () => {
		const entries = JSON.parse("[null]");
		expect(() => sitemap(entries, { origin })).toThrow(
			errors.E_EPHEMERIS_INVALID_VALUE,
		);
	});
});

describe("ephemeris > sitemap > limits", () => {
	function* pages(count: number, path = "/p/"): Generator<string> {
		for (let i = 0; i < count; i++) yield `${path}${i}`;
	}

	it(`takes ${MAX_SITEMAP_URLS} URLs and refuses one more`, () => {
		const xml = sitemap(pages(MAX_SITEMAP_URLS), { origin });
		expect(xml.match(/<url>/g)?.length).toBe(MAX_SITEMAP_URLS);
		expect(() => sitemap(pages(MAX_SITEMAP_URLS + 1), { origin })).toThrow(
			errors.E_EPHEMERIS_SITEMAP_TOO_LARGE,
		);
	});

	it(`refuses a sitemap past ${MAX_SITEMAP_BYTES} bytes`, () => {
		const long = `/${"x".repeat(2000)}/`;
		expect(() => sitemap(pages(30_000, long), { origin })).toThrow(
			/weighs 52428800 bytes at most/,
		);
	});
});

describe("ephemeris > xml text", () => {
	it("escapes the five characters markup reads", () => {
		expect(xmlText(`a&b<c>d"e'f`, "v")).toBe("a&amp;b&lt;c&gt;d&quot;e&apos;f");
	});

	it("keeps tab, line feed and carriage return, and characters past the BMP", () => {
		expect(xmlText("a\tb\nc\rd \u{1F600}", "v")).toBe("a\tb\nc\rd \u{1F600}");
	});

	it("refuses a lone surrogate, U+FFFF and C0 controls", () => {
		for (const bad of ["\uDC00", "￿", "\u0001", "\u001F"]) {
			expect(() => xmlText(bad, "v")).toThrow(
				errors.E_EPHEMERIS_INVALID_CHARACTER,
			);
		}
	});
});
