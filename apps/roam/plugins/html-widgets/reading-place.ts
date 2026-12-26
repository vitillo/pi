// Where a person reads in a widget's frame, kept across versions: each version is a new document, which opens at its
// top. The words in view are reported when a scroll rests, and the next frame is given them and scrolls until they stand
// where they stood: words, as a new version may have more or less above them. Part of the comments' module
// (`comment-bridge.ts`).

import { elementOf, locate, type PageText, pageText, rangeOf, type Words } from "./page-text.ts";

/** The words of one text, and how far below the top of the view they start, in CSS pixels. */
type Seen = Words & { readonly y: number };

/** A reading place: the texts in view from the top down, then the nearest out of it; how far the page is scrolled. */
type Place = { readonly seen: readonly Seen[]; readonly top: number };

/** How long a scroll rests before its place is reported. */
const REST_MS = 100;

/** How long after the page loaded the place is still held, while the widget draws itself and its fonts and images come. */
const HOLD_MS = 1_500;

/** How long a place is held at most, for a page that never finishes loading. */
const LONGEST_MS = 10_000;

/** The texts a place keeps: enough that some are left when the ones being read were rewritten. */
const SEEN_MAX = 16;

/** How much of a text, and of what stands around it, a place keeps. */
const QUOTE_MAX = 120;
const AROUND_MAX = 40;

/** From how many characters found the same a text is taken for the one read before, not another with the same words. */
const SURE = 40;

/** What moves the page by the person's own hand. */
const BY_HAND = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/** Reports each new place as JSON text; `restore` holds one reported before, `release` lets go of it. */
export function readingPlace(report: (json: string) => void): {
	readonly restore: (json: string) => void;
	readonly release: () => void;
} {
	let resting: ReturnType<typeof setTimeout> | undefined;
	let scrolled: Element | undefined;
	let release = () => {};
	let held = false;
	const rested = () => {
		// The page still coming is not where the person reads; its place is reported once let go.
		if (held || scrolled === undefined || !scrolled.isConnected) return;
		report(JSON.stringify(placeIn(scrolled)));
	};
	const settle = () => {
		clearTimeout(resting);
		resting = setTimeout(rested, REST_MS);
	};
	addEventListener(
		"scroll",
		({ target }) => {
			scrolled = target instanceof Element ? target : (document.scrollingElement ?? undefined);
			settle();
		},
		{ capture: true, passive: true },
	);
	const restore = (json: string) => {
		release();
		const place = JSON.parse(json) as Place;
		held = true;
		const hold = () => {
			if (document.body !== null) moveTo(place);
		};
		const changed = new MutationObserver(hold);
		const resized = new ResizeObserver(hold);
		let ending = setTimeout(() => release(), LONGEST_MS);
		const loaded = () => {
			hold();
			clearTimeout(ending);
			ending = setTimeout(() => release(), HOLD_MS);
		};
		const parsed = () => {
			hold();
			resized.observe(document.body);
		};
		release = () => {
			release = () => {};
			held = false;
			changed.disconnect();
			resized.disconnect();
			clearTimeout(ending);
			removeEventListener("load", loaded);
			document.removeEventListener("DOMContentLoaded", parsed);
			for (const kind of BY_HAND) removeEventListener(kind, letGo, true);
			settle();
		};
		const letGo = () => release();
		for (const kind of BY_HAND) addEventListener(kind, letGo, { capture: true, passive: true });
		changed.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
		if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", parsed);
		else parsed();
		if (document.readyState === "complete") loaded();
		else addEventListener("load", loaded);
	};
	return { restore, release: () => release() };
}

/** The place read in `scroller`, the part of the widget scrolled last (the page, or a scrolling box in it). */
function placeIn(scroller: Element): Place {
	const root = scroller === document.scrollingElement;
	const box = root ? undefined : scroller.getBoundingClientRect();
	const top = Math.max(0, box?.top ?? 0);
	const bottom = Math.min(innerHeight, box?.bottom ?? innerHeight);
	const { text, pieces } = pageText();
	const near: {
		readonly node: Text;
		readonly at: number;
		readonly end: number;
		readonly y: number;
		readonly off: number;
	}[] = [];
	const range = document.createRange();
	for (const [index, { at, node }] of pieces.entries()) {
		if (!scroller.contains(node)) continue;
		range.selectNodeContents(node);
		const { top: y, bottom: end, height } = range.getBoundingClientRect();
		if (height === 0) continue;
		// A text begun above the view is in it: its rest is what is being read.
		const off = Math.max(0, top - end, y - bottom);
		near.push({ node, at, end: Math.min(pieces[index + 1]?.at ?? text.length, at + QUOTE_MAX), y, off });
	}
	const seen: Seen[] = [];
	for (const { at, end, y, node } of near.sort((a, b) => a.off - b.off)) {
		const quote = text.slice(at, end);
		if (quote.trim() === "" || stays(node, scroller)) continue;
		seen.push({
			quote,
			before: text.slice(Math.max(0, at - AROUND_MAX), at),
			after: text.slice(end, end + AROUND_MAX),
			y,
		});
		if (seen.length === SEEN_MAX) break;
	}
	return { seen, top: document.scrollingElement?.scrollTop ?? 0 };
}

/** Whether `node` stays put while `scroller` scrolls (a fixed or sticky header): it says nothing of the place. */
function stays(node: Node, scroller: Element): boolean {
	for (let each = elementOf(node); each !== null && each !== scroller; each = each.parentElement) {
		const { position } = getComputedStyle(each);
		if (position === "fixed" || position === "sticky") return true;
	}
	return false;
}

/** Scrolls so that the first of `place`'s texts still here stands where it stood; none is: as far down as before. */
function moveTo({ seen, top }: Place): void {
	const page = pageText();
	const now = landmark(page, seen);
	const range = now === undefined ? undefined : rangeOf(page, now.at, now.quote.length);
	if (now === undefined || range === undefined) {
		document.scrollingElement?.scrollTo({ top, behavior: "instant" });
		return;
	}
	let left = range.getBoundingClientRect().top - now.y;
	for (let each = elementOf(range.startContainer); each !== null; each = each.parentElement) {
		if (Math.abs(left) < 1) return;
		if (each !== document.scrollingElement && !/auto|scroll/.test(getComputedStyle(each).overflowY)) continue;
		const before = each.scrollTop;
		each.scrollBy({ top: left, behavior: "instant" });
		left -= each.scrollTop - before;
	}
}

/** The first text surely the one read before, else the likeliest of them, and where it stands now. */
function landmark(page: PageText, seen: readonly Seen[]): (Seen & { readonly at: number }) | undefined {
	let best: (Seen & { readonly at: number }) | undefined;
	let most = 0;
	for (const each of seen) {
		const found = locate(page, each);
		if (found === undefined) continue;
		const same = each.quote.length + found.same;
		if (same >= SURE) return { ...each, at: found.at };
		if (same <= most) continue;
		most = same;
		best = { ...each, at: found.at };
	}
	return best;
}
