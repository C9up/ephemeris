/**
 * Text for an XML document: escaped, or refused.
 *
 * A sitemap carries what a database holds — a slug, a title — and a `<` or an
 * `&` left as is would open a tag or an entity of its own. Every character
 * that has a meaning in markup is written as an entity, in text and in
 * attribute values alike.
 *
 * Some characters have no place in an XML 1.0 document at all, escaped or
 * not: the control characters other than tab, line feed and carriage return,
 * U+FFFE, U+FFFF, and a surrogate that is not half of a pair. A parser stops
 * on them, so the document would be lost from that point. They are refused
 * rather than dropped: a value that silently loses a character is no longer
 * the value the caller gave.
 */

import { E_EPHEMERIS_INVALID_CHARACTER } from "./errors.js";

const FORBIDDEN = /[^\t\n\r -퟿-�\u{10000}-\u{10FFFF}]/u;

const ENTITIES: Readonly<Record<string, string>> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&apos;",
};

/** `U+0007`: how a refused character is named in an error. */
function codePoint(char: string): string {
	return `U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;
}

/** Throws when `value` holds a character XML 1.0 cannot hold. */
export function checkXmlCharacters(value: string, what: string): void {
	const found = FORBIDDEN.exec(value);
	if (found)
		throw new E_EPHEMERIS_INVALID_CHARACTER([what, codePoint(found[0])]);
}

/** `value` as XML text or attribute content, `what` naming it in an error. */
export function xmlText(value: string, what: string): string {
	checkXmlCharacters(value, what);
	return value.replace(/[&<>"']/g, (char) => ENTITIES[char] ?? char);
}
