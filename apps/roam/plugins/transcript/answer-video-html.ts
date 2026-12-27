// Raw HTML `<video>` forwarding and bare local video path scanning for `AnswerMarkdown`.
// Keeps fenced code blocks (` ``` ` / `~~~`) and inline backtick code spans untouched so literal markup in code
// never turns into a rendered element.

import { lastName } from "@earendil-works/pi-roam/v1";
import { pathOf } from "./answer-mentions.ts";

export const RAW_VIDEO_PREFIX = "/__answer_video?src=";

export function decodeVideoSrc(src: string): string {
	if (!src.startsWith(RAW_VIDEO_PREFIX)) return src;
	try {
		return decodeURIComponent(src.slice(RAW_VIDEO_PREFIX.length));
	} catch {
		return src;
	}
}

const HAS_VIDEO_TAG = /<\s*video\b/i;
const FENCE_OPEN = /^[ \t]{0,3}(`{3,}|~{3,})/;
const VIDEO_ELEMENT = /<video\b((?:[^>"']|"[^"]*"|'[^']*')*)(?:\/>|>([\s\S]*?)<\/video\s*>)/gi;
const SOURCE_TAG = /<source\b((?:[^>"']|"[^"]*"|'[^']*')*)\/?>/gi;
const ATTR_PATTERN = /([A-Za-z_:][\w.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const POSITIVE_INT = /^\d+$/;
const HTML_TAG = /<[^>]*>/g;

/**
 * Rewrites complete `<video ...>...</video>` and `<video .../>` tags outside fenced code blocks and inline code spans
 * into `<img src="/__answer_video?src=..." ...>` tags that pass through Elanor's HTML allowlist to `AnswerImage` with
 * `media: "video"`. Incomplete streaming `<video` tags stay untouched until closed.
 */
export function rewriteHtmlVideos(markdown: string): string {
	if (!markdown.includes("<") || !HAS_VIDEO_TAG.test(markdown)) return markdown;
	const spans = nonCodeSpans(markdown);
	let out = "";
	let cursor = 0;
	for (const [start, end] of spans) {
		if (start > cursor) out += markdown.slice(cursor, start);
		out += rewriteVideoSegment(markdown.slice(start, end));
		cursor = end;
	}
	if (cursor < markdown.length) out += markdown.slice(cursor);
	return out;
}

function rewriteVideoSegment(segment: string): string {
	if (!HAS_VIDEO_TAG.test(segment)) return segment;
	VIDEO_ELEMENT.lastIndex = 0;
	return segment.replace(VIDEO_ELEMENT, (whole, attrList: string, body: string | undefined) => {
		const attrs = parseAttrs(attrList);
		const src = (attrs.get("src") ?? firstSourceSrc(body ?? ""))?.trim();
		if (src === undefined || src === "") return whole;
		const title = attrs.get("title")?.trim();
		const ariaLabel = attrs.get("aria-label")?.trim();
		const fallbackText = stripInnerTags(body ?? "");
		const strippedSrc = stripQueryHash(src);
		const alt =
			nonEmpty(ariaLabel) ?? nonEmpty(title) ?? nonEmpty(fallbackText) ?? nonEmpty(lastName(strippedSrc)) ?? src;
		const width = attrs.get("width")?.trim();
		const height = attrs.get("height")?.trim();
		const encodedSrc = /^https?:\/\//i.test(src) ? src : `${RAW_VIDEO_PREFIX}${encodeURIComponent(src)}`;
		const parts = [`<img src="${escapeHtmlAttr(encodedSrc)}"`, `alt="${escapeHtmlAttr(alt)}"`];
		if (title !== undefined && title !== "") parts.push(`title="${escapeHtmlAttr(title)}"`);
		if (width !== undefined && POSITIVE_INT.test(width)) parts.push(`width="${width}"`);
		if (height !== undefined && POSITIVE_INT.test(height)) parts.push(`height="${height}"`);
		return `${parts.join(" ")}>`;
	});
}

function firstSourceSrc(body: string): string | undefined {
	if (body === "") return undefined;
	SOURCE_TAG.lastIndex = 0;
	for (const match of body.matchAll(SOURCE_TAG)) {
		const attrs = parseAttrs(match[1] ?? "");
		const src = attrs.get("src")?.trim();
		if (src !== undefined && src !== "") return src;
	}
	return undefined;
}

function parseAttrs(attrList: string): Map<string, string> {
	const out = new Map<string, string>();
	ATTR_PATTERN.lastIndex = 0;
	for (const [, rawName = "", doubleQuoted, singleQuoted, unquoted] of attrList.matchAll(ATTR_PATTERN)) {
		const name = rawName.toLowerCase();
		if (out.has(name)) continue;
		const val = doubleQuoted ?? singleQuoted ?? unquoted;
		if (val !== undefined) out.set(name, decodeBasicEntities(val));
	}
	return out;
}

function stripInnerTags(body: string): string {
	if (body === "") return "";
	return decodeBasicEntities(body.replace(HTML_TAG, " ")).replace(/\s+/g, " ").trim();
}

function stripQueryHash(url: string): string {
	const cut = url.search(/[?#]/);
	return cut === -1 ? url : url.slice(0, cut);
}

function nonEmpty(value: string | undefined): string | undefined {
	return value !== undefined && value !== "" ? value : undefined;
}

function decodeBasicEntities(text: string): string {
	if (!text.includes("&")) return text;
	return text
		.replaceAll("&quot;", '"')
		.replaceAll("&#39;", "'")
		.replaceAll("&apos;", "'")
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&amp;", "&");
}

function escapeHtmlAttr(value: string): string {
	return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * Character `[start, end)` ranges of `markdown` that lie outside fenced code blocks and inline backtick code spans.
 */
function nonCodeSpans(markdown: string): [number, number][] {
	const spans: [number, number][] = [];
	let plainStart = 0;
	let index = 0;
	const length = markdown.length;

	while (index < length) {
		const atLineStart = index === 0 || markdown[index - 1] === "\n";
		if (atLineStart) {
			const lineEnd = markdown.indexOf("\n", index);
			const line = markdown.slice(index, lineEnd === -1 ? length : lineEnd);
			const fenceMatch = FENCE_OPEN.exec(line);
			if (fenceMatch !== null) {
				const fence = fenceMatch[1]!;
				const fenceChar = fence[0]!;
				// CommonMark backtick info strings cannot contain backticks.
				const info = line.slice(fenceMatch[0].length);
				if (fenceChar !== "`" || !info.includes("`")) {
					if (index > plainStart) spans.push([plainStart, index]);
					let scan = lineEnd === -1 ? length : lineEnd + 1;
					const closeRe = new RegExp(`^[ \\t]{0,3}${fenceChar}{${fence.length},}[ \\t]*$`);
					while (scan < length) {
						const nextNl = markdown.indexOf("\n", scan);
						const candidateLine = markdown.slice(scan, nextNl === -1 ? length : nextNl).replace(/\r$/, "");
						scan = nextNl === -1 ? length : nextNl + 1;
						if (closeRe.test(candidateLine)) break;
					}
					index = scan;
					plainStart = index;
					continue;
				}
			}
		}

		if (markdown[index] === "`") {
			let ticks = 1;
			while (index + ticks < length && markdown[index + ticks] === "`") ticks++;
			const closeIndex = findClosingBackticks(markdown, index + ticks, ticks);
			if (closeIndex !== -1) {
				if (index > plainStart) spans.push([plainStart, index]);
				index = closeIndex + ticks;
				plainStart = index;
				continue;
			}
			index += ticks;
			continue;
		}

		index++;
	}

	if (plainStart < length) spans.push([plainStart, length]);
	return spans;
}

function findClosingBackticks(markdown: string, from: number, count: number): number {
	let pos = from;
	const length = markdown.length;
	while (pos < length) {
		// Unclosed inline code cannot cross a blank line into another block.
		if (markdown[pos] === "\n" && markdown[pos + 1] === "\n") return -1;
		if (markdown[pos] === "`") {
			let run = 1;
			while (pos + run < length && markdown[pos + run] === "`") run++;
			if (run === count) return pos;
			pos += run;
			continue;
		}
		pos++;
	}
	return -1;
}

const HAS_VIDEO_EXT = /\.(?:mp4|m4v|mov|webm|ogv)\b/i;
const BARE_VIDEO_TOKEN =
	/(?:^|(?<=[\s([{"']))((?:file:\/\/\/[^\s<>)"'`]+|(?:~\/|\.\.?\/|\/|[A-Za-z]:[\\/])[^\s<>)"'`]+|[\p{L}\p{N}_.-]+(?:\/[\p{L}\p{N}_.-]+)+)\.(?:mp4|m4v|mov|webm|ogv)(?:#t=\d+(?:\.\d+)?(?:,\d+(?:\.\d+)?)?)?)(?=$|[\s)\]}"'.,;:!?])/giu;

/**
 * Extracts bare local video file paths written directly in prose (`text`), excluding remote `http(s):` URLs.
 */
export function bareVideoPathsInText(text: string): readonly { readonly raw: string; readonly label: string }[] {
	if (!HAS_VIDEO_EXT.test(text)) return NO_BARE_VIDEOS;
	const found: { readonly raw: string; readonly label: string }[] = [];
	BARE_VIDEO_TOKEN.lastIndex = 0;
	for (const match of text.matchAll(BARE_VIDEO_TOKEN)) {
		const token = match[1];
		if (token === undefined) continue;
		const hashCut = token.indexOf("#");
		const base = hashCut === -1 ? token : token.slice(0, hashCut);
		const checked = pathOf(base);
		if (checked === undefined) continue;
		const fragment = hashCut === -1 ? "" : token.slice(hashCut);
		found.push({ raw: `${checked}${fragment}`, label: lastName(checked) || checked });
	}
	return found.length === 0 ? NO_BARE_VIDEOS : found;
}

const NO_BARE_VIDEOS: readonly { readonly raw: string; readonly label: string }[] = [];
