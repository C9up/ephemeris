/**
 * `@c9up/ephemeris/sitemap`: the list of a site's pages, for search engines.
 *
 * The checks are in `sitemap-values.ts`, `urlset.ts` and `url-extensions.ts`:
 * every page on the site's origin, text escaped, the protocol's values and
 * limits only.
 *
 * A small site writes its sitemap at once with `sitemap`. A large one reads
 * its pages from a database: `sitemapStream` and `splitSitemaps` take an
 * async iterable and hold one `<url>`, or at most one sitemap file, at a time,
 * whatever the number of pages. Past 50,000 URLs or 50 MB the list has to be
 * split into several sitemaps, which `sitemapIndex` lists.
 */

import {
	E_EPHEMERIS_INVALID_VALUE,
	E_EPHEMERIS_SITEMAP_TOO_LARGE,
} from "./errors.js";
import {
	byteLength,
	MAX_SITEMAP_BYTES,
	MAX_SITEMAP_URLS,
	parseOrigin,
	siteUrl,
	w3cDatetime,
} from "./sitemap-values.js";
import { NS_ALL } from "./url-extensions.js";
import {
	type SitemapInput,
	type SitemapOptions,
	urlElement,
	urlsetClose,
	urlsetOpen,
} from "./urlset.js";
import { xmlText } from "./xml.js";

export {
	MAX_SITEMAP_BYTES,
	MAX_SITEMAP_URLS,
	MAX_URL_LENGTH,
} from "./sitemap-values.js";
export {
	type Alternate,
	languageVariants,
	MAX_ALTERNATES,
	MAX_IMAGES,
	MAX_VIDEO_TAGS,
	MAX_VIDEOS,
	type Relationship,
	type SitemapImage,
	type SitemapVideo,
	type VideoPlatform,
} from "./url-extensions.js";
export type {
	ChangeFrequency,
	SitemapEntry,
	SitemapInput,
	SitemapOptions,
} from "./urlset.js";

/** Pages, from an array, a generator, or an async source such as a database cursor. */
export type SitemapEntries =
	| Iterable<SitemapInput>
	| AsyncIterable<SitemapInput>;

/** The most sitemaps one index may list (sitemaps.org). */
export const MAX_INDEX_SITEMAPS = 50_000;

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>\n';
const INDEX_OPEN =
	'<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n';
const INDEX_CLOSE = "</sitemapindex>\n";

/**
 * What one document may still take: a count and a size, each checked before
 * an element is written, so a document is never written past its limit.
 */
class Budget {
	readonly #maxItems: number;
	readonly #maxBytes: number;
	#items = 0;
	#bytes: number;

	constructor(maxItems: number, maxBytes: number, frame: string) {
		this.#maxItems = maxItems;
		this.#maxBytes = maxBytes;
		this.#bytes = byteLength(frame);
	}

	get items(): number {
		return this.#items;
	}

	/** Whether an element of `size` bytes still fits. */
	fits(size: number): boolean {
		return this.#items < this.#maxItems && this.#bytes + size <= this.#maxBytes;
	}

	/** Counts an element of `size` bytes in, or says which limit it would pass. */
	take(size: number, document: string): void {
		if (this.#items >= this.#maxItems) {
			throw new E_EPHEMERIS_SITEMAP_TOO_LARGE([
				`${document} lists ${this.#maxItems} entries at most`,
			]);
		}
		if (this.#bytes + size > this.#maxBytes) {
			throw new E_EPHEMERIS_SITEMAP_TOO_LARGE([
				`${document} weighs ${this.#maxBytes} bytes at most, uncompressed`,
			]);
		}
		this.#items += 1;
		this.#bytes += size;
	}
}

/**
 * The sitemap of `entries`, as one XML document.
 *
 * Past 50,000 URLs or 50 MB it throws `E_EPHEMERIS_SITEMAP_TOO_LARGE`: such a
 * site needs several sitemaps and an index, which `splitSitemaps` and
 * `sitemapIndex` write.
 */
export function sitemap(
	entries: Iterable<SitemapInput>,
	options: SitemapOptions,
): string {
	const origin = parseOrigin(options.origin);
	// Sized with the head that declares every namespace: the one written may
	// be shorter, never longer.
	const budget = new Budget(
		MAX_SITEMAP_URLS,
		MAX_SITEMAP_BYTES,
		urlsetOpen(NS_ALL) + urlsetClose(),
	);
	const parts: string[] = [];
	let namespaces = 0;
	for (const entry of entries) {
		const element = urlElement(entry, origin, `entries[${budget.items}]`);
		budget.take(byteLength(element.xml), "a sitemap");
		parts.push(element.xml);
		namespaces |= element.namespaces;
	}
	return urlsetOpen(namespaces) + parts.join("") + urlsetClose();
}

/**
 * The same document as `sitemap`, written as it is read: the head, one
 * `<url>` per entry, then the closing tag.
 *
 * An entry that fails its checks, or one past the limits, ends the stream
 * with the error before the closing tag is written: what was already sent is
 * not a complete document, and a response streamed from it must be aborted,
 * not ended.
 */
export async function* sitemapStream(
	entries: SitemapEntries,
	options: SitemapOptions,
): AsyncGenerator<string, void, undefined> {
	const origin = parseOrigin(options.origin);
	const budget = new Budget(
		MAX_SITEMAP_URLS,
		MAX_SITEMAP_BYTES,
		urlsetOpen(NS_ALL) + urlsetClose(),
	);
	// The head goes out before any page is read, so it declares every
	// extension's namespace: an unused declaration is valid XML.
	yield urlsetOpen(NS_ALL);
	for await (const entry of entries) {
		const element = urlElement(entry, origin, `entries[${budget.items}]`);
		budget.take(byteLength(element.xml), "a sitemap");
		yield element.xml;
	}
	yield urlsetClose();
}

/** One sitemap of an index. */
export interface SitemapIndexEntry {
	/** Where the sitemap is served: absolute on the site's origin, or a path resolved against it. */
	loc: string;
	/** When the newest page it lists last changed. */
	lastmod?: Date | string;
}

/**
 * The sitemap index listing `sitemaps`, as one XML document.
 *
 * The same checks as a sitemap: each location on the site's origin, a W3C
 * Datetime `lastmod`, at most 50,000 sitemaps and 50 MB.
 */
export function sitemapIndex(
	sitemaps: Iterable<string | SitemapIndexEntry>,
	options: SitemapOptions,
): string {
	const origin = parseOrigin(options.origin);
	const budget = new Budget(
		MAX_INDEX_SITEMAPS,
		MAX_SITEMAP_BYTES,
		XML_DECLARATION + INDEX_OPEN + INDEX_CLOSE,
	);
	const parts = [XML_DECLARATION, INDEX_OPEN];
	for (const input of sitemaps) {
		const where = `sitemaps[${budget.items}]`;
		const entry: SitemapIndexEntry =
			typeof input === "string" ? { loc: input } : input;
		if (typeof entry !== "object" || entry === null) {
			throw new E_EPHEMERIS_INVALID_VALUE([
				where,
				"must be a URL or an object with loc",
			]);
		}
		const loc = xmlText(
			siteUrl(entry.loc, origin, `${where}.loc`),
			`${where}.loc`,
		);
		const lastmod =
			entry.lastmod === undefined
				? ""
				: `<lastmod>${w3cDatetime(entry.lastmod, `${where}.lastmod`)}</lastmod>`;
		const element = `<sitemap><loc>${loc}</loc>${lastmod}</sitemap>\n`;
		budget.take(byteLength(element), "a sitemap index");
		parts.push(element);
	}
	parts.push(INDEX_CLOSE);
	return parts.join("");
}

export interface SplitSitemapsOptions extends SitemapOptions {
	/**
	 * Where sitemap `n` (from 1) is served, on the site's origin. By default
	 * `/sitemaps/<n>.xml`.
	 */
	location?: (n: number) => string;
	/** URLs per sitemap: at most, and by default, 50,000. */
	maxUrls?: number;
	/** Uncompressed bytes per sitemap: at most, and by default, 50 MB. */
	maxBytes?: number;
}

/** One sitemap written by `splitSitemaps`. */
export interface SitemapFile {
	/** Its number, from 1. */
	n: number;
	/** Its absolute URL: the `loc` the index gives it. */
	loc: string;
	/** The newest `lastmod` among its pages, when they have one. */
	lastmod?: string;
	/** The number of pages it lists. */
	urls: number;
	/** The document. */
	xml: string;
}

/** The smallest `maxBytes` accepted: the frame plus one URL of the longest length, with room for its fields. */
const MIN_SPLIT_BYTES = 4096;

function checkLimit(
	value: number | undefined,
	low: number,
	high: number,
	what: string,
): number {
	if (value === undefined) return high;
	if (!Number.isInteger(value) || value < low || value > high) {
		throw new E_EPHEMERIS_INVALID_VALUE([
			what,
			`must be an integer from ${low} to ${high}, not ${JSON.stringify(value)}`,
		]);
	}
	return value;
}

/**
 * The time a W3C Datetime names, for comparing two of them: the epoch
 * millisecond, and the fraction digits past it. The profile allows any number
 * of fraction digits, and `Date.parse` stops at the millisecond, so two
 * values within the same millisecond would compare equal.
 */
interface Instant {
	ms: number;
	/** Fraction digits past the millisecond, trailing zeros removed. */
	rest: string;
}

function instant(value: string): Instant {
	const fraction = /\.(\d+)/.exec(value)?.[1];
	if (fraction === undefined) return { ms: Date.parse(value), rest: "" };
	// The milliseconds are cut, not rounded, before parsing: how far an
	// engine reads past them is not specified.
	const millis = fraction.slice(0, 3).padEnd(3, "0");
	return {
		ms: Date.parse(value.replace(`.${fraction}`, `.${millis}`)),
		rest: fraction.slice(3).replace(/0+$/, ""),
	};
}

/** Whether `a` is a later time than `b`. */
function isLater(a: Instant, b: Instant): boolean {
	if (a.ms !== b.ms) return a.ms > b.ms;
	const width = Math.max(a.rest.length, b.rest.length);
	return a.rest.padEnd(width, "0") > b.rest.padEnd(width, "0");
}

/**
 * `entries` split into as many sitemaps as the limits ask for, yielded one by
 * one, each as soon as it is full: only the sitemap being filled is held in
 * memory. Give each file's `loc` and `lastmod` to `sitemapIndex` to list them.
 *
 * A file is yielded complete or not at all: an entry that fails its checks
 * throws before the file holding it is yielded.
 *
 * ```ts
 * const files: SitemapIndexEntry[] = []
 * for await (const file of splitSitemaps(products(), { origin })) {
 *   await write(`public/sitemaps/${file.n}.xml`, file.xml)
 *   files.push({ loc: file.loc, lastmod: file.lastmod })
 * }
 * await write('public/sitemap.xml', sitemapIndex(files, { origin }))
 * ```
 */
export async function* splitSitemaps(
	entries: SitemapEntries,
	options: SplitSitemapsOptions,
): AsyncGenerator<SitemapFile, void, undefined> {
	const origin = parseOrigin(options.origin);
	const maxUrls = checkLimit(options.maxUrls, 1, MAX_SITEMAP_URLS, "maxUrls");
	const maxBytes = checkLimit(
		options.maxBytes,
		MIN_SPLIT_BYTES,
		MAX_SITEMAP_BYTES,
		"maxBytes",
	);
	const location = options.location ?? ((n: number) => `/sitemaps/${n}.xml`);
	const frame = urlsetOpen(NS_ALL) + urlsetClose();

	let n = 1;
	let parts: string[] = [];
	let newest: { text: string; at: Instant } | undefined;
	let namespaces = 0;
	let budget = new Budget(maxUrls, maxBytes, frame);
	let read = 0;

	const file = (): SitemapFile => {
		const loc = siteUrl(location(n), origin, `location(${n})`);
		const written: SitemapFile = {
			n,
			loc,
			urls: budget.items,
			xml: urlsetOpen(namespaces) + parts.join("") + urlsetClose(),
		};
		if (newest !== undefined) written.lastmod = newest.text;
		return written;
	};

	for await (const entry of entries) {
		const where = `entries[${read}]`;
		read += 1;
		const element = urlElement(entry, origin, where);
		const size = byteLength(element.xml);
		if (!budget.fits(size) && budget.items > 0) {
			yield file();
			n += 1;
			parts = [];
			newest = undefined;
			namespaces = 0;
			budget = new Budget(maxUrls, maxBytes, frame);
		}
		budget.take(size, "a sitemap");
		parts.push(element.xml);
		namespaces |= element.namespaces;
		if (typeof entry === "object" && entry.lastmod !== undefined) {
			const text = w3cDatetime(entry.lastmod, `${where}.lastmod`);
			const at = instant(text);
			if (newest === undefined || isLater(at, newest.at)) newest = { text, at };
		}
	}
	if (budget.items > 0) yield file();
}

/**
 * `chunks` compressed with gzip, for a `sitemap.xml.gz` or a response with
 * `Content-Encoding: gzip`. It uses `CompressionStream`, the web standard
 * Node, Workers and browsers share.
 */
export async function* gzip(
	chunks: Iterable<string> | AsyncIterable<string>,
): AsyncGenerator<Uint8Array<ArrayBuffer>, void, undefined> {
	const compression = new CompressionStream("gzip");
	const writer = compression.writable.getWriter();
	const reader = compression.readable.getReader();
	const encoder = new TextEncoder();
	// The source is read by hand rather than with `for await`: the reading
	// side must be able to close it while the writing side still waits for
	// its next chunk, which `for await` only does from inside its own loop.
	const source = iteratorOf(chunks);
	let sourceOpen = true;
	const closeSource = async (): Promise<void> => {
		if (!sourceOpen) return;
		sourceOpen = false;
		await source.return?.();
	};
	// Writing and reading run side by side: the stream only takes more input
	// once its output is read.
	const feeding = (async () => {
		try {
			// A chunk may end on the first half of a surrogate pair whose
			// second half opens the next chunk: encoded alone, each half would
			// become U+FFFD. The first half waits for the next chunk.
			let pending = "";
			while (true) {
				// The reading side may close the source at any await of this
				// loop: it is not read again after that.
				if (!sourceOpen) return;
				let step: IteratorResult<string>;
				try {
					step = await source.next();
				} catch (error) {
					// A source that throws is done: it is not closed again.
					sourceOpen = false;
					throw error;
				}
				if (step.done === true) {
					sourceOpen = false;
					break;
				}
				if (!sourceOpen) return;
				const text = pending + step.value;
				const last = text.charCodeAt(text.length - 1);
				const split = last >= 0xd800 && last <= 0xdbff;
				pending = split ? text.slice(-1) : "";
				const whole = split ? text.slice(0, -1) : text;
				if (whole !== "") await writer.write(encoder.encode(whole));
			}
			if (pending !== "") await writer.write(encoder.encode(pending));
			await writer.close();
		} catch (error) {
			await writer.abort(error).catch(() => undefined);
			// As `for await` does, the first error wins over a failed close.
			await closeSource().catch(() => undefined);
			throw error;
		}
	})();
	// Its failure is rethrown below; this keeps it from being reported as
	// unhandled while the reading side is still running.
	feeding.catch(() => undefined);
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			yield value;
		}
		await feeding;
	} finally {
		await reader.cancel().catch(() => undefined);
		// A reader that stops early closes the source, even one waiting for
		// its next chunk, so it can let go of what it holds.
		await closeSource();
	}
}

/** The iterator of `chunks`, sync or async, read with `await` either way. */
function iteratorOf(
	chunks: Iterable<string> | AsyncIterable<string>,
): Iterator<string> | AsyncIterator<string> {
	return Symbol.asyncIterator in chunks
		? chunks[Symbol.asyncIterator]()
		: chunks[Symbol.iterator]();
}
