import { describe, expect, it } from "vitest";
import { errors } from "../../src/index.js";
import {
	type Alternate,
	languageVariants,
	MAX_ALTERNATES,
	MAX_IMAGES,
	MAX_VIDEO_TAGS,
	type SitemapVideo,
	sitemap,
} from "../../src/sitemap.js";

const origin = "https://acme.example";

const video: SitemapVideo = {
	thumbnailLoc: "https://cdn.example/t.jpg",
	title: "Grilling steaks",
	description: "How to grill a steak",
	contentLoc: "https://cdn.example/v.mp4",
};

/** JSON from outside the type system, as a request or a database row would bring it. */
function untyped<T>(json: string): T {
	const value: T = JSON.parse(json);
	return value;
}

describe("ephemeris > sitemap > language versions", () => {
	const variants: Alternate[] = [
		{ hreflang: "en", href: "/en/pricing" },
		{ hreflang: "de-ch", href: "/de-ch/preise" },
		{ hreflang: "zh-hant", href: "/zh/pricing" },
		{ hreflang: "X-Default", href: "/en/pricing" },
	];

	it("writes one xhtml:link per version, codes in their conventional case", () => {
		const xml = sitemap([{ loc: "/en/pricing", alternates: variants }], {
			origin,
		});
		expect(xml).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
		expect(xml).toContain(
			'<xhtml:link rel="alternate" hreflang="en" href="https://acme.example/en/pricing"/>' +
				'<xhtml:link rel="alternate" hreflang="de-CH" href="https://acme.example/de-ch/preise"/>' +
				'<xhtml:link rel="alternate" hreflang="zh-Hant" href="https://acme.example/zh/pricing"/>' +
				'<xhtml:link rel="alternate" hreflang="x-default" href="https://acme.example/en/pricing"/>',
		);
	});

	it("declares no namespace a sitemap does not use", () => {
		const xml = sitemap(["/"], { origin });
		expect(xml).not.toContain("xmlns:");
	});

	it("takes a version on another domain", () => {
		const xml = sitemap(
			[
				{
					loc: "/en/",
					alternates: [{ hreflang: "de", href: "https://acme.example.de/" }],
				},
			],
			{ origin },
		);
		expect(xml).toContain('href="https://acme.example.de/"');
	});

	it("refuses a code Google does not read, and a code given twice", () => {
		for (const hreflang of ["es-419", "english", "en_GB", "e", ""]) {
			expect(() =>
				sitemap([{ loc: "/", alternates: [{ hreflang, href: "/" }] }], {
					origin,
				}),
			).toThrow(errors.E_EPHEMERIS_INVALID_VALUE);
		}
		expect(() =>
			sitemap(
				[
					{
						loc: "/",
						alternates: [
							{ hreflang: "de-CH", href: "/a" },
							{ hreflang: "de-ch", href: "/b" },
						],
					},
				],
				{ origin },
			),
		).toThrow(/de-CH is given twice/);
	});

	it("refuses a version URL that is not http(s), and too many versions", () => {
		expect(() =>
			sitemap(
				[{ loc: "/", alternates: [{ hreflang: "en", href: "javascript:x" }] }],
				{ origin },
			),
		).toThrow(errors.E_EPHEMERIS_INVALID_URL);
		const many = Array.from({ length: MAX_ALTERNATES + 1 }, (_, i) => ({
			hreflang: `a${String.fromCharCode(97 + (i % 26))}`,
			href: `/${i}`,
		}));
		expect(() => sitemap([{ loc: "/", alternates: many }], { origin })).toThrow(
			/more than 100/,
		);
		expect(() =>
			sitemap([untyped('{"loc":"/","alternates":[{"href":"/"}]}')], { origin }),
		).toThrow(errors.E_EPHEMERIS_INVALID_VALUE);
		expect(() =>
			sitemap([untyped('{"loc":"/","alternates":{}}')], { origin }),
		).toThrow(/must be an array/);
	});

	it("builds every version's entry, each listing all of them", () => {
		const entries = languageVariants(variants, { changefreq: "weekly" });
		expect(entries.map((e) => e.loc)).toEqual([
			"/en/pricing",
			"/de-ch/preise",
			"/zh/pricing",
		]);
		for (const entry of entries) {
			expect(entry.alternates).toBe(variants);
			expect(entry.changefreq).toBe("weekly");
		}
		expect(sitemap(entries, { origin }).match(/<xhtml:link/g)?.length).toBe(12);
	});

	it("keeps the entries of one origin when versions span several domains", () => {
		const spread: Alternate[] = [
			{ hreflang: "en", href: "https://acme.example/" },
			{ hreflang: "de", href: "https://acme.example.de/" },
			{ hreflang: "fr", href: "https://[bad" },
		];
		const entries = languageVariants(spread, {}, origin);
		expect(entries.map((e) => e.loc)).toEqual(["https://acme.example/"]);
		expect(entries[0]?.alternates).toHaveLength(3);
	});
});

describe("ephemeris > sitemap > images", () => {
	it("writes image:loc for each image, on any host", () => {
		const xml = sitemap(
			[
				{
					loc: "/",
					images: ["/a.jpg", { loc: "https://cdn.example/b.png?w=1&h=2" }],
				},
			],
			{ origin },
		);
		expect(xml).toContain(
			'xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"',
		);
		expect(xml).toContain(
			"<image:image><image:loc>https://acme.example/a.jpg</image:loc></image:image>" +
				"<image:image><image:loc>https://cdn.example/b.png?w=1&amp;h=2</image:loc></image:image>",
		);
	});

	it(`refuses more than ${MAX_IMAGES} images and an image without a URL`, () => {
		const images = Array.from(
			{ length: MAX_IMAGES + 1 },
			(_, i) => `/${i}.jpg`,
		);
		expect(() => sitemap([{ loc: "/", images }], { origin })).toThrow(
			errors.E_EPHEMERIS_INVALID_VALUE,
		);
		expect(() =>
			sitemap([untyped('{"loc":"/","images":[{}]}')], { origin }),
		).toThrow(errors.E_EPHEMERIS_INVALID_URL);
	});
});

describe("ephemeris > sitemap > videos", () => {
	it("writes every tag Google reads, in its schema's order", () => {
		const xml = sitemap(
			[
				{
					loc: "/videos/steak",
					videos: [
						{
							...video,
							playerLoc: "https://acme.example/player?v=1&x=2",
							duration: 600,
							expirationDate: "2027-01-01",
							rating: 4.2,
							viewCount: 12345,
							publicationDate: new Date(Date.UTC(2026, 10, 28, 9, 0, 0)),
							tags: ["steak", "meat"],
							familyFriendly: true,
							restriction: { relationship: "allow", countries: ["ch", "FR"] },
							requiresSubscription: false,
							uploader: { name: "Chef <Ann>", info: "/chefs/ann" },
							platform: { relationship: "deny", platforms: ["tv"] },
							live: false,
						},
					],
				},
			],
			{ origin },
		);
		expect(xml).toContain(
			"<video:video>" +
				"<video:thumbnail_loc>https://cdn.example/t.jpg</video:thumbnail_loc>" +
				"<video:title>Grilling steaks</video:title>" +
				"<video:description>How to grill a steak</video:description>" +
				"<video:content_loc>https://cdn.example/v.mp4</video:content_loc>" +
				"<video:player_loc>https://acme.example/player?v=1&amp;x=2</video:player_loc>" +
				"<video:duration>600</video:duration>" +
				"<video:expiration_date>2027-01-01</video:expiration_date>" +
				"<video:rating>4.2</video:rating>" +
				"<video:view_count>12345</video:view_count>" +
				"<video:publication_date>2026-11-28T09:00:00.000Z</video:publication_date>" +
				"<video:tag>steak</video:tag><video:tag>meat</video:tag>" +
				"<video:family_friendly>yes</video:family_friendly>" +
				'<video:restriction relationship="allow">CH FR</video:restriction>' +
				"<video:requires_subscription>no</video:requires_subscription>" +
				'<video:uploader info="https://acme.example/chefs/ann">Chef &lt;Ann&gt;</video:uploader>' +
				'<video:platform relationship="deny">tv</video:platform>' +
				"<video:live>no</video:live>" +
				"</video:video>",
		);
	});

	it("needs a content or player URL, neither the page's own", () => {
		const { contentLoc: _, ...noFile } = video;
		expect(() => sitemap([{ loc: "/", videos: [noFile] }], { origin })).toThrow(
			/needs contentLoc or playerLoc/,
		);
		expect(() =>
			sitemap([{ loc: "/v", videos: [{ ...video, contentLoc: "/v" }] }], {
				origin,
			}),
		).toThrow(/must not be the page's own URL/);
	});

	it("refuses text past Google's lengths, and empty text", () => {
		expect(() =>
			sitemap([{ loc: "/", videos: [{ ...video, title: "x".repeat(101) }] }], {
				origin,
			}),
		).toThrow(errors.E_EPHEMERIS_TOO_LONG);
		expect(() =>
			sitemap(
				[{ loc: "/", videos: [{ ...video, description: "x".repeat(2049) }] }],
				{ origin },
			),
		).toThrow(errors.E_EPHEMERIS_TOO_LONG);
		expect(() =>
			sitemap([{ loc: "/", videos: [{ ...video, title: "  " }] }], { origin }),
		).toThrow(errors.E_EPHEMERIS_INVALID_VALUE);
		expect(() =>
			sitemap(
				[
					{
						loc: "/",
						videos: [{ ...video, uploader: { name: "x".repeat(256) } }],
					},
				],
				{ origin },
			),
		).toThrow(errors.E_EPHEMERIS_TOO_LONG);
	});

	it("refuses values out of Google's bounds", () => {
		const bad: Partial<SitemapVideo>[] = [
			{ duration: 0 },
			{ duration: 28_801 },
			{ duration: 1.5 },
			{ rating: 5.1 },
			{ rating: -1 },
			{ viewCount: -1 },
			{ tags: Array.from({ length: MAX_VIDEO_TAGS + 1 }, (_, i) => `t${i}`) },
			{ restriction: { relationship: "allow", countries: [] } },
			{ restriction: { relationship: "allow", countries: ["CHE"] } },
			{ restriction: { relationship: "allow", countries: ["CH", "ch"] } },
			{ platform: { relationship: "allow", platforms: [] } },
		];
		for (const fields of bad) {
			expect(() =>
				sitemap([{ loc: "/", videos: [{ ...video, ...fields }] }], { origin }),
			).toThrow(errors.E_EPHEMERIS_INVALID_VALUE);
		}
		for (const json of [
			'{"restriction":{"relationship":"maybe","countries":["CH"]}}',
			'{"platform":{"relationship":"allow","platforms":["watch"]}}',
			'{"familyFriendly":"yes"}',
			'{"restriction":"CH"}',
			'{"uploader":"Ann"}',
			'{"platform":"web"}',
			'{"rating":"4"}',
		]) {
			expect(() =>
				sitemap(
					[
						{
							loc: "/",
							videos: [{ ...video, ...untyped<Partial<SitemapVideo>>(json) }],
						},
					],
					{
						origin,
					},
				),
			).toThrow(errors.E_EPHEMERIS_INVALID_VALUE);
		}
		expect(() =>
			sitemap([untyped('{"loc":"/","videos":[null]}')], { origin }),
		).toThrow(errors.E_EPHEMERIS_INVALID_VALUE);
	});

	it("takes the dates Google's schema takes, and no other", () => {
		for (const publicationDate of ["2026-11-28", "2026-11-28T09:30:15+01:00"]) {
			expect(
				sitemap([{ loc: "/", videos: [{ ...video, publicationDate }] }], {
					origin,
				}),
			).toContain(`<video:publication_date>${publicationDate}<`);
		}
		for (const expirationDate of ["2026", "2026-11", "2026-11-28T09:30Z"]) {
			expect(() =>
				sitemap([{ loc: "/", videos: [{ ...video, expirationDate }] }], {
					origin,
				}),
			).toThrow(errors.E_EPHEMERIS_INVALID_DATE);
		}
		expect(() =>
			sitemap(
				[
					{
						loc: "/",
						videos: [
							{
								...video,
								...untyped<Partial<SitemapVideo>>('{"publicationDate":5}'),
							},
						],
					},
				],
				{ origin },
			),
		).toThrow(errors.E_EPHEMERIS_INVALID_DATE);
	});

	it("keeps the uploader's page on the page's host", () => {
		expect(() =>
			sitemap(
				[
					{
						loc: "/",
						videos: [
							{
								...video,
								uploader: { name: "Ann", info: "https://evil.example/ann" },
							},
						],
					},
				],
				{ origin },
			),
		).toThrow(/must be on the page's host acme\.example/);
	});
});
