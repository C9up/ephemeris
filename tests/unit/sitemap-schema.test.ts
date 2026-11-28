/**
 * What ephemeris writes, checked by the official schemas with xmllint:
 * sitemaps.org's for the urlset and the index, Google's for the image and
 * video extensions. `scripts/fetch-sitemap-xsd.mjs` fetches them; CI runs it
 * and installs xmllint, so there the test always runs. Locally it runs once
 * both are there.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
	languageVariants,
	type SitemapEntry,
	sitemap,
	sitemapIndex,
} from "../../src/sitemap.js";

const schemas = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"..",
	".cache",
	"sitemap-xsd",
);

function hasXmllint(): boolean {
	try {
		execFileSync("xmllint", ["--version"], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
}

const ready = hasXmllint() && existsSync(join(schemas, "urlset.xsd"));
const work = mkdtempSync(join(tmpdir(), "ephemeris-xsd-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** xmllint's verdict on `xml` against `schema`: its output, and whether it passed. */
function validate(
	xml: string,
	schema: string,
): { ok: boolean; output: string } {
	const file = join(work, "doc.xml");
	writeFileSync(file, xml);
	try {
		const output = execFileSync(
			"xmllint",
			["--noout", "--nonet", "--schema", join(schemas, schema), file],
			{ encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
		);
		return { ok: true, output };
	} catch (error) {
		const stderr =
			typeof error === "object" && error !== null && "stderr" in error
				? String(error.stderr)
				: String(error);
		return { ok: false, output: stderr };
	}
}

const origin = "https://acme.example";

describe("ephemeris > sitemap > official schemas", () => {
	it("has xmllint and the schemas in CI", () => {
		if (process.env.CI) expect(ready).toBe(true);
	});

	it.runIf(ready)("a sitemap with every extension is valid", () => {
		const entries: SitemapEntry[] = [
			...languageVariants(
				[
					{ hreflang: "en", href: "/en/" },
					{ hreflang: "de-CH", href: "/de-ch/" },
					{ hreflang: "x-default", href: "/en/" },
				],
				{ lastmod: "2026-11-28", changefreq: "weekly", priority: 0.8 },
			),
			{
				loc: "/videos/steak?a=1&b=2",
				lastmod: new Date(Date.UTC(2026, 10, 28)),
				images: ["/a.jpg", "https://cdn.example/b.png"],
				videos: [
					{
						thumbnailLoc: "https://cdn.example/t.jpg",
						title: "Grilling <steaks> & more",
						description: "How to grill",
						contentLoc: "https://cdn.example/v.mp4",
						playerLoc: "https://acme.example/player?v=1",
						duration: 600,
						expirationDate: "2027-01-01",
						rating: 4.2,
						viewCount: 12,
						publicationDate: "2026-11-28T09:30:15+01:00",
						tags: ["steak", "meat"],
						familyFriendly: true,
						restriction: { relationship: "allow", countries: ["CH", "FR"] },
						requiresSubscription: false,
						uploader: { name: "Ann", info: "/chefs/ann" },
						platform: { relationship: "deny", platforms: ["tv"] },
						live: false,
					},
				],
			},
		];
		const result = validate(sitemap(entries, { origin }), "urlset.xsd");
		expect(result.output).toBe("");
		expect(result.ok).toBe(true);
	});

	it.runIf(ready)("a plain sitemap and an index are valid", () => {
		expect(validate(sitemap(["/"], { origin }), "urlset.xsd").ok).toBe(true);
		const index = sitemapIndex(
			["/sitemaps/1.xml", { loc: "/sitemaps/2.xml", lastmod: "2026-11-28" }],
			{ origin },
		);
		expect(validate(index, "siteindex.xsd").ok).toBe(true);
	});

	it.runIf(ready)("the schemas do refuse a broken sitemap", () => {
		const broken = sitemap(["/"], { origin }).replace("<loc>", "<lok>");
		expect(validate(broken, "urlset.xsd").ok).toBe(false);
	});
});
