/**
 * Fetches the official sitemap schemas the schema tests validate against,
 * into `.cache/sitemap-xsd/` (ignored by git), with the two schemas the tests
 * add (`tests/fixtures/xsd/`).
 *
 * They are fetched rather than committed: Google's schemas are "All Rights
 * Reserved", and this package is MIT.
 *
 *     node scripts/fetch-sitemap-xsd.mjs
 */

import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(root, ".cache", "sitemap-xsd");

const SCHEMAS = [
	"https://www.sitemaps.org/schemas/sitemap/0.9/sitemap.xsd",
	"https://www.sitemaps.org/schemas/sitemap/0.9/siteindex.xsd",
	"https://www.google.com/schemas/sitemap-image/1.1/sitemap-image.xsd",
	"https://www.google.com/schemas/sitemap-video/1.1/sitemap-video.xsd",
];

mkdirSync(target, { recursive: true });
for (const url of SCHEMAS) {
	const response = await fetch(url);
	if (!response.ok) {
		throw new Error(`${url} answered ${response.status}`);
	}
	writeFileSync(
		join(target, url.split("/").pop() ?? ""),
		await response.text(),
	);
	console.log(`fetched ${url}`);
}
for (const file of ["urlset.xsd", "xhtml-link.xsd"]) {
	copyFileSync(
		join(root, "tests", "fixtures", "xsd", file),
		join(target, file),
	);
}
console.log(`schemas in ${target}`);
