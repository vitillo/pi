// A widget's text as the modules in its frame read it: its words in one string, and where a stretch of them stands now.
// Words are found by their text, what stood around them breaking a tie, so they are found in a later version and after
// the widget drew itself anew.

/** A text node's part of the page's text: where it starts there, and whether its first space was left out. */
export type Piece = { readonly at: number; readonly node: Text; readonly lead: number };

/** The page's text, runs of white space as one space and blocks apart, with the text nodes it is made of. */
export type PageText = { readonly text: string; readonly pieces: readonly Piece[] };

/** The elements whose text isn't the page's words. */
const UNREAD = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "SELECT", "OPTION"]);

/** The elements that stand in a line of text: any other keeps its words apart from its neighbours'. */
const INLINE =
	"a,abbr,b,bdi,bdo,cite,code,del,dfn,em,font,i,ins,kbd,label,mark,q,s,small,span,strong,sub,sup,time,u,var";

/** The element `node` is, or stands in. */
export function elementOf(node: Node): Element | null {
	return node instanceof Element ? node : node.parentElement;
}

/** The page's text as it is now (see `PageText`). */
export function pageText(): PageText {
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

/** Words with what stood around them: what they are found by. */
export type Words = { readonly quote: string; readonly before: string; readonly after: string };

/** Where words stand in a page's text, and how much of the text around them (in characters) is the same there. */
export type Found = { readonly at: number; readonly same: number };

/** Where `words` stand in `page`: of several places, the one with the most of the same text around it. */
export function locate({ text }: PageText, { quote, before, after }: Words): Found | undefined {
	let best: Found | undefined;
	for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1)) {
		let same = 0;
		while (same < before.length && text[at - 1 - same] === before[before.length - 1 - same]) same++;
		let next = 0;
		while (next < after.length && text[at + quote.length + next] === after[next]) next++;
		if (best === undefined || same + next > best.same) best = { at, same: same + next };
	}
	return best;
}

/** The `length` characters of `page`'s text from `start`, in the document. */
export function rangeOf({ text, pieces }: PageText, start: number, length: number): Range | undefined {
	const range = document.createRange();
	const last = start + length - 1;
	let started = false;
	for (const [index, { at, node, lead }] of pieces.entries()) {
		const end = pieces[index + 1]?.at ?? text.length;
		if (!started && start < end) {
			range.setStart(node, rawOffset(node.data, start - at + lead));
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
