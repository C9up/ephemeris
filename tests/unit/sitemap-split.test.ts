import { describe, expect, it } from "vitest";
import { errors } from "../../src/index.js";
import {
	gzip,
	MAX_SITEMAP_URLS,
	type SitemapFile,
	type SitemapInput,
	sitemap,
	sitemapIndex,
	sitemapStream,
	splitSitemaps,
} from "../../src/sitemap.js";

const origin = "https://acme.example";

/** Pages read one at a time, counting how many were read. */
function source(count: number): {
	read: () => number;
	pages: AsyncGenerator<SitemapInput>;
} {
	let read = 0;
	async function* pages(): AsyncGenerator<SitemapInput> {
		for (let i = 0; i < count; i++) {
			read += 1;
			yield `/p/${i}`;
		}
	}
	return { read: () => read, pages: pages() };
}

async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
	const out: T[] = [];
	for await (const item of items) out.push(item);
	return out;
}

describe("ephemeris > sitemap > stream", () => {
	it("writes the same document as sitemap, chunk by chunk", async () => {
		const entries: SitemapInput[] = [
			"/",
			{ loc: "/a", lastmod: "2026-11-28", changefreq: "daily", priority: 0.5 },
		];
		const chunks = await collect(sitemapStream(entries, { origin }));
		expect(chunks).toHaveLength(4);
		// The same document, but for the head: a stream declares every
		// extension's namespace before it has read a page.
		const head = /^[^\n]*\n<urlset[^>]*>\n/;
		expect(chunks[0]).toContain(
			'xmlns:video="http://www.google.com/schemas/sitemap-video/1.1"',
		);
		expect(chunks.join("").replace(head, "")).toBe(
			sitemap(entries, { origin }).replace(head, ""),
		);
	});

	it("reads its source as it writes", async () => {
		const { read, pages } = source(10);
		const stream = sitemapStream(pages, { origin });
		await stream.next();
		await stream.next();
		expect(read()).toBe(1);
	});

	it("ends with the error, before the closing tag, on a bad entry", async () => {
		const chunks: string[] = [];
		await expect(async () => {
			for await (const chunk of sitemapStream(["/", "https://evil.example/"], {
				origin,
			}))
				chunks.push(chunk);
		}).rejects.toThrow(errors.E_EPHEMERIS_INVALID_URL);
		expect(chunks.join("")).not.toContain("</urlset>");
	});

	it(`ends with an error past ${MAX_SITEMAP_URLS} URLs`, async () => {
		await expect(
			collect(sitemapStream(source(MAX_SITEMAP_URLS + 1).pages, { origin })),
		).rejects.toThrow(errors.E_EPHEMERIS_SITEMAP_TOO_LARGE);
	});
});

describe("ephemeris > sitemap > index", () => {
	it("writes the sitemapindex of the protocol", () => {
		expect(
			sitemapIndex(
				["/sitemaps/1.xml", { loc: "/sitemaps/2.xml", lastmod: "2026-11-28" }],
				{ origin },
			),
		).toBe(
			[
				'<?xml version="1.0" encoding="UTF-8"?>',
				'<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
				"<sitemap><loc>https://acme.example/sitemaps/1.xml</loc></sitemap>",
				"<sitemap><loc>https://acme.example/sitemaps/2.xml</loc><lastmod>2026-11-28</lastmod></sitemap>",
				"</sitemapindex>",
				"",
			].join("\n"),
		);
	});

	it("refuses what a sitemap refuses", () => {
		expect(() =>
			sitemapIndex(["https://evil.example/s.xml"], { origin }),
		).toThrow(errors.E_EPHEMERIS_INVALID_URL);
		expect(() =>
			sitemapIndex([{ loc: "/s.xml", lastmod: "soon" }], { origin }),
		).toThrow(errors.E_EPHEMERIS_INVALID_DATE);
		expect(() => sitemapIndex(JSON.parse("[1]"), { origin })).toThrow(
			errors.E_EPHEMERIS_INVALID_VALUE,
		);
	});

	it("refuses more than 50,000 sitemaps", () => {
		function* many(): Generator<string> {
			for (let i = 0; i <= 50_000; i++) yield `/s/${i}.xml`;
		}
		expect(() => sitemapIndex(many(), { origin })).toThrow(
			/a sitemap index lists 50000 entries at most/,
		);
	});
});

describe("ephemeris > sitemap > split", () => {
	it(`splits at exactly ${MAX_SITEMAP_URLS} URLs`, async () => {
		const exact = await collect(
			splitSitemaps(source(MAX_SITEMAP_URLS).pages, { origin }),
		);
		expect(exact.map((f) => f.urls)).toEqual([MAX_SITEMAP_URLS]);

		const oneMore = await collect(
			splitSitemaps(source(MAX_SITEMAP_URLS + 1).pages, { origin }),
		);
		expect(oneMore.map((f) => [f.n, f.urls, f.loc])).toEqual([
			[1, MAX_SITEMAP_URLS, "https://acme.example/sitemaps/1.xml"],
			[2, 1, "https://acme.example/sitemaps/2.xml"],
		]);
		expect(oneMore[1]?.xml).toBe(
			sitemap([`/p/${MAX_SITEMAP_URLS}`], { origin }),
		);
	});

	it("holds one sitemap at a time: 200,000 pages are read file by file", async () => {
		const { read, pages } = source(200_000);
		const split = splitSitemaps(pages, { origin });
		const first = await split.next();
		// The first file is yielded once the entry that does not fit is read.
		expect(read()).toBe(MAX_SITEMAP_URLS + 1);
		expect(first.value?.urls).toBe(MAX_SITEMAP_URLS);
		let files = 1;
		for await (const file of split) {
			files += 1;
			expect(file.urls).toBe(MAX_SITEMAP_URLS);
		}
		expect(files).toBe(4);
		expect(read()).toBe(200_000);
	});

	it("splits on size as well as count, with lower limits", async () => {
		const files = await collect(
			splitSitemaps(source(500).pages, { origin, maxUrls: 200 }),
		);
		expect(files.map((f) => f.urls)).toEqual([200, 200, 100]);

		const bySize = await collect(
			splitSitemaps(source(500).pages, { origin, maxBytes: 4096 }),
		);
		expect(bySize.length).toBeGreaterThan(1);
		for (const file of bySize) {
			expect(new TextEncoder().encode(file.xml).length).toBeLessThanOrEqual(
				4096,
			);
		}
		expect(bySize.reduce((sum, f) => sum + f.urls, 0)).toBe(500);
	});

	it("refuses limits above the protocol's, or below what one URL needs", async () => {
		for (const options of [
			{ maxUrls: MAX_SITEMAP_URLS + 1 },
			{ maxUrls: 0 },
			{ maxUrls: 1.5 },
			{ maxBytes: 52_428_801 },
			{ maxBytes: 100 },
		]) {
			await expect(
				collect(splitSitemaps(["/"], { origin, ...options })),
			).rejects.toThrow(errors.E_EPHEMERIS_INVALID_VALUE);
		}
	});

	it("gives each file the newest lastmod of its pages, across time zones", async () => {
		const [file] = await collect(
			splitSitemaps(
				[
					{ loc: "/a", lastmod: "2026-11-28T10:00:00+02:00" },
					{ loc: "/b", lastmod: "2026-11-28T09:00:00Z" },
					{ loc: "/c" },
					{ loc: "/d", lastmod: "2026-11" },
				],
				{ origin },
			),
		);
		expect(file?.lastmod).toBe("2026-11-28T09:00:00Z");
	});

	it("tells apart two lastmods within the same millisecond (bug 013)", async () => {
		const newest = async (
			...lastmods: string[]
		): Promise<string | undefined> => {
			const [file] = await collect(
				splitSitemaps(
					lastmods.map((lastmod, i) => ({ loc: `/p/${i}`, lastmod })),
					{ origin },
				),
			);
			return file?.lastmod;
		};
		expect(
			await newest(
				"2026-12-16T12:00:00.000100Z",
				"2026-12-16T12:00:00.000900Z",
			),
		).toBe("2026-12-16T12:00:00.000900Z");
		expect(
			await newest(
				"2026-12-16T12:00:00.000900Z",
				"2026-12-16T12:00:00.000100Z",
			),
		).toBe("2026-12-16T12:00:00.000900Z");
		expect(
			await newest(
				"2026-12-16T13:00:00.0001+01:00",
				"2026-12-16T12:00:00.00009Z",
			),
		).toBe("2026-12-16T13:00:00.0001+01:00");
		// The same instant written two ways: the first one stays.
		expect(
			await newest("2026-12-16T12:00:00.5Z", "2026-12-16T12:00:00.500000Z"),
		).toBe("2026-12-16T12:00:00.5Z");
		expect(
			await newest("2026-12-16T12:00:00.0019Z", "2026-12-16T12:00:00.002Z"),
		).toBe("2026-12-16T12:00:00.002Z");
	});

	it("leaves lastmod out when no page has one, and yields nothing for no page", async () => {
		const [file] = await collect(splitSitemaps(["/a"], { origin }));
		expect(file && "lastmod" in file).toBe(false);
		expect(await collect(splitSitemaps([], { origin }))).toEqual([]);
	});

	it("uses the given location, which must be on the origin", async () => {
		const [file] = await collect(
			splitSitemaps(["/a"], { origin, location: (n) => `/maps/page-${n}.xml` }),
		);
		expect(file?.loc).toBe("https://acme.example/maps/page-1.xml");
		await expect(
			collect(
				splitSitemaps(["/a"], {
					origin,
					location: () => "https://evil.example/s.xml",
				}),
			),
		).rejects.toThrow(errors.E_EPHEMERIS_INVALID_URL);
	});

	it("never yields the file holding a bad entry", async () => {
		const yielded: SitemapFile[] = [];
		await expect(async () => {
			for await (const file of splitSitemaps(
				["/a", "/b", "/c", "https://evil.example/"],
				{ origin, maxUrls: 2 },
			))
				yielded.push(file);
		}).rejects.toThrow(/entries\[3\]\.loc/);
		expect(yielded.map((f) => f.urls)).toEqual([2]);
	});

	it("lists the files it wrote in an index", async () => {
		const files = await collect(
			splitSitemaps(source(5).pages, { origin, maxUrls: 2 }),
		);
		const index = sitemapIndex(files, { origin });
		expect(index.match(/<sitemap>/g)?.length).toBe(3);
	});
});

describe("ephemeris > sitemap > gzip", () => {
	async function gunzip(parts: Uint8Array<ArrayBuffer>[]): Promise<string> {
		const stream = new Blob(parts)
			.stream()
			.pipeThrough(new DecompressionStream("gzip"));
		return new Response(stream).text();
	}

	it("compresses to exactly the uncompressed document", async () => {
		const entries = Array.from({ length: 2000 }, (_, i) => `/p/${i}`);
		const xml = (await collect(sitemapStream(entries, { origin }))).join("");
		const parts = await collect(gzip(sitemapStream(entries, { origin })));
		expect(parts[0]?.[0]).toBe(0x1f);
		expect(parts[0]?.[1]).toBe(0x8b);
		expect(await gunzip(parts)).toBe(xml);
	});

	it("takes a plain string list", async () => {
		expect(await gunzip(await collect(gzip(["a", "b"])))).toBe("ab");
	});

	it("keeps a character whose surrogate pair is split across chunks", async () => {
		for (const chunks of [
			["Bonjour \uD83D", "\uDE00"],
			["\uD83D", "", "\uDE00!"],
			["a\uD83D"],
		]) {
			const parts = await collect(gzip(chunks));
			const bytes = new Uint8Array(
				await new Response(
					new Blob(parts).stream().pipeThrough(new DecompressionStream("gzip")),
				).arrayBuffer(),
			);
			expect(bytes).toEqual(new TextEncoder().encode(chunks.join("")));
		}
	});

	it("ends with the source's error", async () => {
		await expect(
			collect(gzip(sitemapStream(["/", "//evil.example/"], { origin }))),
		).rejects.toThrow(errors.E_EPHEMERIS_INVALID_URL);
	});

	it("closes a source waiting for its next chunk, once, when the reader stops (bug 012)", async () => {
		// Hard to compress, so the stream gives output before the source ends.
		let seed = 1;
		const noise = Array.from({ length: 256 * 1024 }, () => {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			return String.fromCharCode(33 + (seed % 90));
		}).join("");
		let returnCalls = 0;
		let waiting = false;
		let release: (() => void) | undefined;
		let given = false;
		const chunks: AsyncIterable<string> = {
			[Symbol.asyncIterator]: () => ({
				next: async (): Promise<IteratorResult<string>> => {
					if (!given) {
						given = true;
						return { done: false, value: noise };
					}
					waiting = true;
					await new Promise<void>((resolve) => {
						release = resolve;
					});
					waiting = false;
					return { done: true, value: undefined };
				},
				return: async (): Promise<IteratorResult<string>> => {
					returnCalls += 1;
					release?.();
					return { done: true, value: undefined };
				},
			}),
		};

		const compressed = gzip(chunks);
		const first = await compressed.next();
		expect(first.done).toBe(false);
		await compressed.return(undefined);
		await new Promise((resolve) => setTimeout(resolve, 10));

		expect(returnCalls).toBe(1);
		expect(waiting).toBe(false);
	});

	it("does not close a source that ended on its own", async () => {
		let returnCalls = 0;
		const chunks: AsyncIterable<string> = {
			[Symbol.asyncIterator]: () => {
				let i = 0;
				return {
					next: async (): Promise<IteratorResult<string>> =>
						i < 2
							? { done: false, value: String(i++) }
							: { done: true, value: undefined },
					return: async (): Promise<IteratorResult<string>> => {
						returnCalls += 1;
						return { done: true, value: undefined };
					},
				};
			},
		};
		expect(await gunzip(await collect(gzip(chunks)))).toBe("01");
		expect(returnCalls).toBe(0);
	});

	it("stops cleanly when the reader stops early", async () => {
		const compressed = gzip(sitemapStream(source(100_000).pages, { origin }));
		await compressed.next();
		await expect(compressed.return(undefined)).resolves.toEqual({
			done: true,
			value: undefined,
		});
	});
});
