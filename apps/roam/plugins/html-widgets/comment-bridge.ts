// Comments inside a widget's frame: what the person selected, reported to the view (which draws the button and the
// panel, outside the frame), and the commented words marked (CSS highlights) and scrolled to. It adds nothing to the
// widget's document and changes none of it. Words are found by their text, what stood around them breaking a tie, so a
// comment finds its words in a later version and after the widget drew itself anew. Bundled as `pi.state`'s module is
// (`build-state-bridge.ts`) and run in the frame by the inline bridge (`frame.ts`).

import type { CommentAnchor } from "./contract.ts";
import type { CommentMark, FrameRect } from "./own.ts";

/** The inline bridge as this module uses it: `post` to the view, `listen` to what the view posts. */
export type CommentChannel = {
	readonly post: (message: Record<string, unknown>) => void;
	readonly listen: (heard: (message: FrameOrder) => void) => void;
};

/** What the view tells the frame: the comments' words to mark and the one looked at, or words to scroll to. */
export type FrameOrder =
	| {
			readonly kind: "comment-marks";
			readonly marks: readonly CommentMark[];
			readonly active: CommentAnchor | null;
			readonly limits: { readonly quote: number; readonly context: number; readonly heading: number };
	  }
	| { readonly kind: "comment-reveal"; readonly anchor: CommentAnchor };

/** A text node's part of the page's text: where it starts there, and whether its first space was left out. */
type Piece = { readonly at: number; readonly node: Text; readonly lead: number };

/** The page's text, runs of white space as one space and blocks apart, with the text nodes it is made of. */
type PageText = { readonly text: string; readonly pieces: readonly Piece[] };

/** The elements whose text isn't the page's words. */
const UNREAD = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "SELECT", "OPTION"]);

/** The elements that stand in a line of text: any other keeps its words apart from its neighbours'. */
const INLINE =
	"a,abbr,b,bdi,bdo,cite,code,del,dfn,em,font,i,ins,kbd,label,mark,q,s,small,span,strong,sub,sup,time,u,var";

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

	listen((order) => {
		if (order.kind === "comment-reveal") {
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

/** The element `node` is, or stands in. */
function elementOf(node: Node): Element | null {
	return node instanceof Element ? node : node.parentElement;
}

/** The page's text as it is now (see `PageText`). */
function pageText(): PageText {
	const pieces: Piece[] = [];
	const parts: string[] = [];
	let at = 0;
	let spaced = true;
	let block: Element | null = null;
	const add = (words: string) => {
		parts.push(words);
		at += words.length;
		spaced = words.endsWith(" ");
	};
	const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) =>
		node instanceof Element
			? UNREAD.has(node.tagName.toUpperCase())
				? NodeFilter.FILTER_REJECT
				: NodeFilter.FILTER_SKIP
			: NodeFilter.FILTER_ACCEPT,
	);
	for (let node = walk.nextNode(); node !== null; node = walk.nextNode()) {
		// The walker shows text nodes alone: elements are skipped or left out whole.
		const text = node as Text;
		const own = text.parentElement!.closest(`:not(${INLINE})`);
		if (own !== block && !spaced) add(" ");
		block = own;
		const words = text.data.replace(/\s+/g, " ");
		const lead = spaced && words.startsWith(" ") ? 1 : 0;
		if (words.length === lead) continue;
		pieces.push({ at, node: text, lead });
		add(words.slice(lead));
	}
	return { text: parts.join(""), pieces };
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

/** Where `anchor`'s words stand in `page`: of several places, the one with the most of the same text around it. */
function find({ text, pieces }: PageText, anchor: CommentAnchor): Range | undefined {
	const { quote, before, after } = anchor;
	let best: number | undefined;
	let most = -1;
	for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1)) {
		let same = 0;
		while (same < before.length && text[at - 1 - same] === before[before.length - 1 - same]) same++;
		let next = 0;
		while (next < after.length && text[at + quote.length + next] === after[next]) next++;
		if (same + next <= most) continue;
		most = same + next;
		best = at;
	}
	if (best === undefined) return undefined;
	const range = document.createRange();
	const last = best + quote.length - 1;
	let started = false;
	for (const [index, { at, node, lead }] of pieces.entries()) {
		const end = pieces[index + 1]?.at ?? text.length;
		if (!started && best < end) {
			range.setStart(node, rawOffset(node.data, best - at + lead));
			started = true;
		}
		if (last < end) {
			range.setEnd(node, rawOffset(node.data, last - at + lead) + 1);
			return range;
		}
	}
	return undefined;
}

/** Where character `offset` of `data`, its runs of white space read as one space, stands in `data` itself. */
function rawOffset(data: string, offset: number): number {
	let read = 0;
	let raw = 0;
	while (raw < data.length && read < offset) {
		if (/\s/.test(data[raw]!)) while (raw + 1 < data.length && /\s/.test(data[raw + 1]!)) raw++;
		raw++;
		read++;
	}
	return Math.min(raw, data.length - 1);
}
