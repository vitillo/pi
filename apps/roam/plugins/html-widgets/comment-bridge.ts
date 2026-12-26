// Comments inside a widget's frame: what the person selected, reported to the view (which draws the button and the
// panel, outside the frame), and the commented words marked (CSS highlights) and scrolled to. It adds nothing to the
// widget's document and changes none of it; words are found by their text (`page-text.ts`). The reading place, kept
// across versions, comes in this module too (`reading-place.ts`). Bundled as `pi.state`'s module is
// (`build-state-bridge.ts`) and run in the frame by the inline bridge (`frame.ts`).

import type { CommentAnchor } from "./contract.ts";
import type { CommentMark, FrameRect } from "./own.ts";
import { elementOf, locate, type PageText, pageText, rangeOf } from "./page-text.ts";
import { readingPlace } from "./reading-place.ts";

/** The inline bridge as this module uses it: `post` to the view, `listen` to what the view posts. */
export type CommentChannel = {
	readonly post: (message: Record<string, unknown>) => void;
	readonly listen: (heard: (message: FrameOrder) => void) => void;
};

/** What the view tells the frame: the comments' words to mark and the one looked at, words to scroll to, or the place read before. */
export type FrameOrder =
	| {
			readonly kind: "comment-marks";
			readonly marks: readonly CommentMark[];
			readonly active: CommentAnchor | null;
			readonly limits: { readonly quote: number; readonly context: number; readonly heading: number };
	  }
	| { readonly kind: "comment-reveal"; readonly anchor: CommentAnchor }
	| { readonly kind: "place"; readonly json: string };

/** How long the widget's own changes settle before the marks are drawn anew. */
const REDRAW_MS = 250;

/** How long a selection rests before it is reported. */
const SELECT_MS = 120;

/** The marks' look: a tint over the widget's own colors, light or dark. */
const LOOK = `::highlight(pi-comments){background-color:rgb(224 161 0/.32)}
::highlight(pi-comment-active){background-color:rgb(224 161 0/.62)}`;

/** Starts comments in this frame; nothing is watched until the view asks for marks. */
export function commentBridge({ post, listen }: CommentChannel): void {
	let marks: readonly CommentMark[] = [];
	let active: CommentAnchor | null = null;
	let limits = { quote: 0, context: 0, heading: 0 };
	let shown = new Map<string, Range>();
	let missing = "";
	/** The quote of what is selected now, as last reported. */
	let selected: string | undefined;
	let redraw: ReturnType<typeof setTimeout> | undefined;
	let resting: ReturnType<typeof setTimeout> | undefined;

	const draw = () => {
		const page = marks.length === 0 && active === null ? undefined : pageText();
		shown = new Map();
		const gone: string[] = [];
		for (const { comment, anchor } of marks) {
			const range = page === undefined ? undefined : find(page, anchor);
			if (range === undefined) gone.push(comment);
			else shown.set(comment, range);
		}
		const now = page === undefined || active === null ? undefined : find(page, active);
		CSS.highlights?.set("pi-comments", new Highlight(...shown.values()));
		CSS.highlights?.set("pi-comment-active", new Highlight(...(now === undefined ? [] : [now])));
		const text = gone.join(" ");
		if (text !== missing) post({ kind: "comments-missing", comments: gone });
		missing = text;
	};
	// Watched only while there is something to mark: a widget that draws all the time pays for its comments alone.
	const watch = new MutationObserver(() => {
		if (redraw !== undefined) return;
		redraw = setTimeout(() => {
			redraw = undefined;
			draw();
		}, REDRAW_MS);
	});

	const report = () => {
		const selection = document.getSelection();
		const range = selection !== null && selection.rangeCount > 0 ? selection.getRangeAt(0) : undefined;
		const anchor = range === undefined || range.collapsed ? undefined : anchorOf(range, limits);
		if (anchor === undefined || range === undefined) {
			if (selected !== undefined) post({ kind: "selection", anchor: null });
			selected = undefined;
			return;
		}
		selected = anchor.quote;
		post({ kind: "selection", anchor, rect: rectOf(range) });
	};
	const settle = () => {
		clearTimeout(resting);
		resting = setTimeout(report, SELECT_MS);
	};
	document.addEventListener("selectionchange", settle);
	// The button the view draws stands by the selection: it follows a scroll or a new size.
	const moved = () => {
		if (selected !== undefined) settle();
	};
	addEventListener("scroll", moved, { capture: true, passive: true });
	addEventListener("resize", moved);
	// A click on marked words opens their comment, but a control of the widget's keeps its click.
	addEventListener("click", ({ target, clientX, clientY }) => {
		if (shown.size === 0 || document.getSelection()?.isCollapsed === false) return;
		if (target instanceof Element && target.closest("a,button,input,select,textarea,label,summary,[role=button]"))
			return;
		for (const [comment, range] of shown) {
			for (const { left, right, top, bottom } of range.getClientRects()) {
				if (clientX < left || clientX > right || clientY < top || clientY > bottom) continue;
				post({ kind: "comment-hit", comment });
				return;
			}
		}
	});
	const look = new CSSStyleSheet();
	look.replaceSync(LOOK);
	document.adoptedStyleSheets.push(look);
	const place = readingPlace((json) => post({ kind: "place", json }));

	listen((order) => {
		if (order.kind === "place") {
			place.restore(order.json);
			return;
		}
		if (order.kind === "comment-reveal") {
			place.release();
			const range = find(pageText(), order.anchor);
			if (range !== undefined) reveal(range);
			return;
		}
		// The selected words became a comment's: marked as such, no longer offered.
		const taken = order.active !== null && order.active !== active && order.active.quote === selected;
		({ marks, active, limits } = order);
		if (taken) {
			selected = undefined;
			document.getSelection()?.removeAllRanges();
		}
		watch.disconnect();
		if (marks.length > 0 || active !== null)
			watch.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
		draw();
	});
}

/** The box around `range`, in the frame's own pixels: the view draws its button by it. */
function rectOf(range: Range): FrameRect {
	const { left, top, width, height } = range.getBoundingClientRect();
	return { x: left, y: top, width, height };
}

/** Brings `range` into the middle of what scrolls it, also inside a scrolling part of the widget. */
function reveal(range: Range): void {
	const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
	elementOf(range.startContainer)?.scrollIntoView({ behavior, block: "center", inline: "nearest" });
}

/** The words `range` holds with what stands around them; `undefined` for none, or where the person is writing. */
function anchorOf(
	range: Range,
	limits: { readonly quote: number; readonly context: number; readonly heading: number },
): CommentAnchor | undefined {
	const around = elementOf(range.commonAncestorContainer);
	if (around === null || (around instanceof HTMLElement && around.isContentEditable)) return undefined;
	const { text, pieces } = pageText();
	let start: number | undefined;
	let end = 0;
	for (const { at, node, lead } of pieces) {
		if (!range.intersectsNode(node)) continue;
		const from = node === range.startContainer ? range.startOffset : 0;
		const to = node === range.endContainer ? range.endOffset : node.data.length;
		const words = node.data.slice(from, to);
		if (words.trim() === "") continue;
		const first = from + words.length - words.trimStart().length;
		const last = from + words.trimEnd().length;
		const offset = (raw: number) => at + node.data.slice(0, raw).replace(/\s+/g, " ").length - lead;
		start ??= offset(first);
		end = offset(last);
	}
	if (start === undefined) return undefined;
	end = Math.min(end, start + limits.quote);
	return {
		quote: text.slice(start, end),
		before: text.slice(Math.max(0, start - limits.context), start),
		after: text.slice(end, end + limits.context),
		heading: headingOf(range).slice(0, limits.heading),
	};
}

/** The words of the last heading before `range`, `""` for none. */
function headingOf(range: Range): string {
	let heading: Element | undefined;
	for (const each of document.body.querySelectorAll("h1,h2,h3,h4,h5,h6")) {
		if (range.comparePoint(each, 0) > 0) break;
		heading = each;
	}
	return (heading?.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** Where `anchor`'s words stand in `page` (`locate`). */
function find(page: PageText, anchor: CommentAnchor): Range | undefined {
	const found = locate(page, anchor);
	return found === undefined ? undefined : rangeOf(page, found.at, anchor.quote.length);
}
