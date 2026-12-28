// Floating selection quote bubble and inline comment popover for the transcript: highlight any passage in a
// conversation, click the floating Quote bubble to open a compact question/comment form anchored right beside the
// passage, and press Enter (Add) to append an editable quote chip to the composer while staying in place to annotate
// more passages, or Cmd/Ctrl+Enter (Send) to add and send immediately.

import { Button, Text, TextArea } from "@earendil-works/elanor-react";
import { ChatBubbleIcon, createPortal, useMessages } from "@earendil-works/pi-roam/v1/web";
import {
	type KeyboardEvent as ReactKeyboardEvent,
	type RefObject,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import type { Quote } from "./contract.web.ts";
import { selectedTextWithMentions } from "./mention-copy.ts";
import { messages } from "./messages.ts";
import styles from "./selection-quote.module.css";

/** Maximum selected passage length accepted for quoting. */
export const MAX_SELECTION_QUOTE_LENGTH = 8_000;

/** CSS Custom Highlight name painted while the inline comment form is open. */
const HIGHLIGHT_NAME = "pi-transcript-selection-quote";

/** On the container while the highlight has a range in it: only there its rule matches (selection-quote.module.css). */
const HIGHLIGHTED = "data-quote-highlighted";

/** Minimum margin from viewport edges when placing the floating bubble or comment form. */
const VIEWPORT_MARGIN = 8;

/** Gap between the selection rect and the floating bubble or comment form. */
const ANCHOR_GAP = 8;

/** Preview excerpt limit inside the inline comment form. */
const FORM_EXCERPT_CHARACTERS = 240;

type RectBox = {
	readonly left: number;
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
	readonly width: number;
	readonly height: number;
};

type CapturedSelection = {
	readonly text: string;
	readonly range: Range;
	readonly rect: RectBox;
	readonly hintX?: number | undefined;
};

type OpenForm = {
	readonly text: string;
	readonly range: Range;
	readonly rect: RectBox;
};

/** Selectors for quoteable message content inside a transcript. */
const QUOTEABLE_SELECTOR = "[data-transcript-markdown], [data-transcript-user]";

/** Selectors for non-quoteable controls inside transcript rows. */
const EXCLUDED_SELECTOR = "[data-transcript-answer-foot], [data-transcript-actions], button, textarea, input";

function elementOf(node: Node): HTMLElement | null {
	return node instanceof HTMLElement ? node : node.parentElement;
}

/** Whether `range` selects quoteable message content inside `root`. */
function isQuoteableSelection(root: HTMLElement, range: Range): boolean {
	if (!root.contains(range.commonAncestorContainer)) return false;
	const startEl = elementOf(range.startContainer);
	const endEl = elementOf(range.endContainer);
	if (startEl?.closest(EXCLUDED_SELECTOR) !== null && endEl?.closest(EXCLUDED_SELECTOR) !== null) return false;
	if (startEl?.closest(QUOTEABLE_SELECTOR) !== null || endEl?.closest(QUOTEABLE_SELECTOR) !== null) return true;
	for (const candidate of root.querySelectorAll(QUOTEABLE_SELECTOR)) {
		if (range.intersectsNode(candidate)) return true;
	}
	return false;
}

function toRectBox(rect: DOMRect | DOMRectReadOnly): RectBox {
	return {
		left: rect.left,
		top: rect.top,
		right: rect.right,
		bottom: rect.bottom,
		width: rect.width,
		height: rect.height,
	};
}

/** Computes the visible bounding box of `range` within `scroller` (or `null` when scrolled out of view). */
function visibleSelectionRect(range: Range, scroller: HTMLElement | null): RectBox | null {
	const scrollerBounds = scroller?.getBoundingClientRect();
	const hasScrollerBounds = scrollerBounds !== undefined && scrollerBounds.width > 0 && scrollerBounds.height > 0;
	const rawRects = typeof range.getClientRects === "function" ? [...range.getClientRects()] : [];
	const nonEmpty = rawRects.filter((rect) => rect.width > 0 || rect.height > 0);
	if (nonEmpty.length === 0) {
		const fallback = range.getBoundingClientRect();
		if (hasScrollerBounds && (fallback.bottom <= scrollerBounds.top || fallback.top >= scrollerBounds.bottom)) {
			return null;
		}
		return toRectBox(fallback);
	}
	const visible = hasScrollerBounds
		? nonEmpty.filter((rect) => rect.bottom > scrollerBounds.top && rect.top < scrollerBounds.bottom)
		: nonEmpty;
	if (visible.length === 0) return null;
	let left = Number.POSITIVE_INFINITY;
	let top = Number.POSITIVE_INFINITY;
	let right = Number.NEGATIVE_INFINITY;
	let bottom = Number.NEGATIVE_INFINITY;
	for (const rect of visible) {
		if (rect.left < left) left = rect.left;
		if (rect.top < top) top = rect.top;
		if (rect.right > right) right = rect.right;
		if (rect.bottom > bottom) bottom = rect.bottom;
	}
	return { left, top, right, bottom, width: right - left, height: bottom - top };
}

/** Captures the active browser selection inside `root`, if it is non-empty and inside quoteable transcript text. */
function captureSelection(root: HTMLElement, scroller: HTMLElement | null, hintX?: number): CapturedSelection | null {
	const selection = root.ownerDocument.getSelection();
	if (selection === null || selection.rangeCount < 1 || selection.isCollapsed) return null;
	const range = selection.getRangeAt(0);
	if (!isQuoteableSelection(root, range)) return null;
	const text = selectedTextWithMentions(root, selection).trim();
	if (text === "") return null;
	const rect = visibleSelectionRect(range, scroller);
	if (rect === null) return null;
	return { text, range: range.cloneRange(), rect, hintX };
}

function cutExcerpt(text: string, max: number): string {
	const flat = text.replace(/\s+/g, " ").trim();
	let end = 0;
	let count = 0;
	for (const point of flat) {
		if (count === max) return `${flat.slice(0, end)}…`;
		end += point.length;
		count += 1;
	}
	return flat;
}

/** Clamps a floating box (`width` x `height`) near `anchor` inside the viewport (`preferAbove` flips when needed). */
export function placeFloatingBox({
	anchor,
	width,
	height,
	viewportWidth,
	viewportHeight,
	preferAbove,
	hintX,
}: {
	readonly anchor: RectBox;
	readonly width: number;
	readonly height: number;
	readonly viewportWidth: number;
	readonly viewportHeight: number;
	readonly preferAbove: boolean;
	readonly hintX?: number | undefined;
}): { readonly left: number; readonly top: number } {
	const centerX =
		hintX !== undefined && hintX >= anchor.left - 24 && hintX <= anchor.right + 24
			? hintX
			: anchor.left + anchor.width / 2;
	const maxLeft = Math.max(VIEWPORT_MARGIN, viewportWidth - width - VIEWPORT_MARGIN);
	const left = Math.min(Math.max(VIEWPORT_MARGIN, centerX - width / 2), maxLeft);

	const aboveTop = anchor.top - height - ANCHOR_GAP;
	const belowTop = anchor.bottom + ANCHOR_GAP;
	let top: number;
	if (preferAbove) {
		top = aboveTop >= VIEWPORT_MARGIN ? aboveTop : belowTop;
	} else {
		top = belowTop + height <= viewportHeight - VIEWPORT_MARGIN ? belowTop : aboveTop;
	}
	const maxTop = Math.max(VIEWPORT_MARGIN, viewportHeight - height - VIEWPORT_MARGIN);
	return {
		left: Math.round(left),
		top: Math.round(Math.min(Math.max(VIEWPORT_MARGIN, top), maxTop)),
	};
}

/**
 * Floating selection-to-quote bubble and inline comment popover for a transcript (`container`, `scroller`).
 * Renders only while a quoteable selection is active or the inline comment form is open.
 */
export function SelectionQuote({
	container,
	scroller,
	onQuote,
}: {
	readonly container: RefObject<HTMLElement | null>;
	readonly scroller: RefObject<HTMLElement | null>;
	readonly onQuote: (quote: Quote) => void;
}) {
	const { t } = useMessages(messages);
	const [captured, setCaptured] = useState<CapturedSelection | null>(null);
	const [form, setForm] = useState<OpenForm | null>(null);
	const draggingRef = useRef(false);
	const bubbleRef = useRef<HTMLDivElement>(null);
	const formOpenRef = useRef(false);
	formOpenRef.current = form !== null;

	const refreshSelection = useCallback(
		(hintX?: number) => {
			if (formOpenRef.current) return;
			const root = container.current;
			if (root === null) {
				setCaptured(null);
				return;
			}
			setCaptured(captureSelection(root, scroller.current, hintX));
		},
		[container, scroller],
	);

	// Track selections inside the transcript, deferring bubble display while a pointer drag is in progress.
	useEffect(() => {
		const root = container.current;
		if (root === null) return;
		const doc = root.ownerDocument;
		const win = doc.defaultView;

		const onPointerDown = (event: PointerEvent) => {
			if (event.target instanceof Node && root.contains(event.target)) {
				draggingRef.current = true;
			}
		};
		const onPointerUp = (event: PointerEvent) => {
			if (!draggingRef.current) return;
			draggingRef.current = false;
			refreshSelection(event.clientX);
		};
		const onPointerCancel = () => {
			draggingRef.current = false;
		};
		const onSelectionChange = () => {
			if (formOpenRef.current) return;
			if (draggingRef.current) return;
			refreshSelection();
		};
		const onScrollOrResize = () => {
			if (formOpenRef.current) {
				setForm((current) => {
					if (current === null) return null;
					if (!current.range.startContainer.isConnected || !current.range.endContainer.isConnected) return current;
					const nextRect = visibleSelectionRect(current.range, scroller.current);
					return nextRect === null ? current : { ...current, rect: nextRect };
				});
				return;
			}
			refreshSelection();
		};

		doc.addEventListener("pointerdown", onPointerDown, true);
		win?.addEventListener("pointerup", onPointerUp, true);
		win?.addEventListener("pointercancel", onPointerCancel, true);
		doc.addEventListener("selectionchange", onSelectionChange);
		win?.addEventListener("scroll", onScrollOrResize, true);
		win?.addEventListener("resize", onScrollOrResize);
		return () => {
			doc.removeEventListener("pointerdown", onPointerDown, true);
			win?.removeEventListener("pointerup", onPointerUp, true);
			win?.removeEventListener("pointercancel", onPointerCancel, true);
			doc.removeEventListener("selectionchange", onSelectionChange);
			win?.removeEventListener("scroll", onScrollOrResize, true);
			win?.removeEventListener("resize", onScrollOrResize);
		};
	}, [container, scroller, refreshSelection]);

	// Escape dismisses the floating quote bubble when the comment form isn't open.
	useEffect(() => {
		if (captured === null || form !== null) return;
		const doc = container.current?.ownerDocument;
		if (doc === undefined) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape" && !event.isComposing) {
				setCaptured(null);
			}
		};
		doc.addEventListener("keydown", onKeyDown);
		return () => doc.removeEventListener("keydown", onKeyDown);
	}, [captured, form, container]);

	// Paint a soft custom highlight over the selected range while the inline comment form is open.
	useLayoutEffect(() => {
		if (form === null) return;
		if (typeof CSS === "undefined" || !("highlights" in CSS) || typeof Highlight === "undefined") return;
		if (!form.range.startContainer.isConnected || !form.range.endContainer.isConnected) return;
		const highlight = CSS.highlights.get(HIGHLIGHT_NAME) ?? new Highlight();
		CSS.highlights.set(HIGHLIGHT_NAME, highlight);
		highlight.add(form.range);
		const highlighted = container.current;
		highlighted?.setAttribute(HIGHLIGHTED, "");
		return () => {
			highlighted?.removeAttribute(HIGHLIGHTED);
			highlight.delete(form.range);
			if (highlight.size === 0 && CSS.highlights.get(HIGHLIGHT_NAME) === highlight) {
				CSS.highlights.delete(HIGHLIGHT_NAME);
			}
		};
	}, [form, container]);

	// Position the floating bubble right beside the selection before paint.
	useLayoutEffect(() => {
		const bubble = bubbleRef.current;
		if (bubble === null || captured === null) return;
		const win = bubble.ownerDocument.defaultView;
		const width = bubble.offsetWidth || 96;
		const height = bubble.offsetHeight || 34;
		const pos = placeFloatingBox({
			anchor: captured.rect,
			width,
			height,
			viewportWidth: win?.innerWidth ?? 1024,
			viewportHeight: win?.innerHeight ?? 768,
			preferAbove: true,
			hintX: captured.hintX,
		});
		bubble.style.left = `${pos.left}px`;
		bubble.style.top = `${pos.top}px`;
	}, [captured]);

	const openForm = () => {
		if (captured === null || captured.text.length > MAX_SELECTION_QUOTE_LENGTH) return;
		const next: OpenForm = { text: captured.text, range: captured.range, rect: captured.rect };
		setCaptured(null);
		setForm(next);
		container.current?.ownerDocument.getSelection()?.removeAllRanges();
	};

	const closeForm = useCallback(() => {
		setForm(null);
	}, []);

	const submitForm = useCallback(
		(comment: string, send: boolean) => {
			if (form === null) return;
			const trimmed = comment.trim();
			onQuote({
				kind: "selection",
				markdown: form.text,
				...(trimmed === "" ? {} : { comment: trimmed }),
				...(send ? { send: true } : {}),
			});
			setForm(null);
		},
		[form, onQuote],
	);

	const body = container.current?.ownerDocument.body;
	if (body === undefined) return null;

	if (form !== null) {
		return createPortal(
			<SelectionCommentPopover
				anchor={form.rect}
				onCancel={closeForm}
				onSubmit={submitForm}
				quotedText={form.text}
			/>,
			body,
		);
	}

	if (captured === null) return null;
	const tooLong = captured.text.length > MAX_SELECTION_QUOTE_LENGTH;

	return createPortal(
		<div
			aria-label={t("selectionActions")}
			className={styles.bubble}
			data-selection-quote-bubble=""
			onMouseDown={(event) => event.preventDefault()}
			onPointerDown={(event) => event.preventDefault()}
			ref={bubbleRef}
			role="toolbar"
		>
			<Button
				aria-label={tooLong ? t("selectionTooLongLabel") : t("quoteSelection")}
				data-selection-quote-trigger=""
				density="compact"
				disabled={tooLong}
				hierarchy="tertiary"
				onClick={openForm}
				type="button"
			>
				<ChatBubbleIcon aria-hidden="true" />
				{tooLong ? t("selectionTooLong") : t("quote")}
			</Button>
		</div>,
		body,
	);
}

/** Inline popover form anchored beside the highlighted passage for typing a question or comment. */
function SelectionCommentPopover({
	quotedText,
	anchor,
	onSubmit,
	onCancel,
}: {
	readonly quotedText: string;
	readonly anchor: RectBox;
	readonly onSubmit: (comment: string, send: boolean) => void;
	readonly onCancel: () => void;
}) {
	const { t } = useMessages(messages);
	const [comment, setComment] = useState("");
	const [confirmingDiscard, setConfirmingDiscard] = useState(false);
	const popoverRef = useRef<HTMLDivElement>(null);
	const keepEditingRef = useRef<HTMLButtonElement>(null);
	const commentRef = useRef(comment);
	commentRef.current = comment;

	const isDirty = comment.trim() !== "";
	const isMac = typeof navigator !== "undefined" && /mac/i.test(navigator.platform);
	const sendHint = isMac ? "⌘↵" : "Ctrl↵";

	// Measure and position popover cleanly inside the viewport whenever the anchor moves.
	useLayoutEffect(() => {
		const el = popoverRef.current;
		if (el === null) return;
		const win = el.ownerDocument.defaultView;
		const width = el.offsetWidth || 360;
		const height = el.offsetHeight || 180;
		const pos = placeFloatingBox({
			anchor,
			width,
			height,
			viewportWidth: win?.innerWidth ?? 1024,
			viewportHeight: win?.innerHeight ?? 768,
			preferAbove: false,
		});
		el.style.left = `${pos.left}px`;
		el.style.top = `${pos.top}px`;
	}, [anchor]);

	// Clicking outside saves any typed comment to the composer (so highlighting the next passage never loses it),
	// or dismisses cleanly when blank.
	useEffect(() => {
		const el = popoverRef.current;
		if (el === null) return;
		const doc = el.ownerDocument;
		const onPointerDown = (event: PointerEvent) => {
			if (event.target instanceof Node && el.contains(event.target)) return;
			const current = commentRef.current.trim();
			if (current !== "") onSubmit(current, false);
			else onCancel();
		};
		doc.addEventListener("pointerdown", onPointerDown, true);
		return () => doc.removeEventListener("pointerdown", onPointerDown, true);
	}, [onSubmit, onCancel]);

	const requestCancel = () => {
		if (!isDirty || confirmingDiscard) {
			onCancel();
			return;
		}
		setConfirmingDiscard(true);
		queueMicrotask(() => keepEditingRef.current?.focus());
	};

	const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
		if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
		if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
			event.preventDefault();
			onSubmit(comment, event.metaKey || event.ctrlKey);
		} else if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			requestCancel();
		}
	};

	return (
		<div
			aria-label={t("quoteCommentLabel")}
			className={styles.popover}
			data-selection-quote-form=""
			onKeyDown={(event) => {
				if (event.key === "Escape" && !event.nativeEvent.isComposing) {
					event.preventDefault();
					event.stopPropagation();
					requestCancel();
				}
			}}
			ref={popoverRef}
			role="dialog"
		>
			<Text className={styles.excerpt} data-selection-quote-excerpt="">
				{cutExcerpt(quotedText, FORM_EXCERPT_CHARACTERS)}
			</Text>
			<TextArea
				aria-label={t("quoteCommentLabel")}
				autoFocus
				data-selection-quote-input=""
				onKeyDown={onKeyDown}
				onValueChange={(value: string) => {
					setConfirmingDiscard(false);
					setComment(value);
				}}
				placeholder={t("quoteCommentPlaceholder")}
				value={comment}
			/>
			<div className={styles.actions}>
				{confirmingDiscard ? (
					<>
						<Text className={styles.discardPrompt} role="status">
							{t("discardQuoteComment")}
						</Text>
						<div className={styles.actionGroup}>
							<Button
								data-selection-quote-discard=""
								density="compact"
								hierarchy="secondary"
								onClick={onCancel}
								semantic="negative"
								type="button"
							>
								{t("discard")}
							</Button>
							<Button
								density="compact"
								onClick={() => setConfirmingDiscard(false)}
								ref={keepEditingRef}
								type="button"
							>
								{t("keepEditing")}
							</Button>
						</div>
					</>
				) : (
					<div className={styles.actionGroup}>
						<Button
							data-selection-quote-cancel=""
							density="compact"
							hierarchy="tertiary"
							onClick={requestCancel}
							type="button"
						>
							{t("cancel")}
						</Button>
						<Button
							data-selection-quote-add=""
							density="compact"
							onClick={() => onSubmit(comment, false)}
							type="button"
						>
							{isDirty ? t("add") : t("quote")}
						</Button>
						<Button
							data-selection-quote-send=""
							density="compact"
							hierarchy="secondary"
							onClick={() => onSubmit(comment, true)}
							type="button"
						>
							{t("send")}
							<span aria-hidden="true" className={styles.shortcut}>
								{sendHint}
							</span>
						</Button>
					</div>
				)}
			</div>
		</div>
	);
}
