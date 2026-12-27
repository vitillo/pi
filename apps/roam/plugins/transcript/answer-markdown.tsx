// Transcript Markdown resolves mentions and paths inside Elanor’s blocks, and draws GitHub's HTML (pictures as links).

import type { UrlTransform } from "@earendil-works/elanor-markdown/core";
import {
	CodeBlock,
	imageLinks,
	Markdown,
	type MarkdownCodeBlockProps,
	type MarkdownComponents,
	type MarkdownContentProps,
	type MarkdownElementProps,
	type MarkdownFileReferenceProps,
	type MarkdownHeadingProps,
	type MarkdownImageProps,
	type MarkdownInlineCodeProps,
	type MarkdownLinkProps,
	type MarkdownMentionProps,
	markdownComponents,
	useMarkdownBlockOpen,
} from "@earendil-works/elanor-markdown/react";
import { Heading, InlineCode } from "@earendil-works/elanor-react";
import { isFullPath } from "@earendil-works/pi-roam/v1";
import { useComponent, useLinkHref } from "@earendil-works/pi-roam/v1/web";
import {
	type ComponentType,
	cloneElement,
	createContext,
	Fragment,
	isValidElement,
	type ReactElement,
	type ReactNode,
	use,
	useCallback,
	useMemo,
	useSyncExternalStore,
} from "react";
import { type AnswerMentions, codeOf, KnownMentionsContext, runView } from "./answer-chips.tsx";
import styles from "./answer-markdown.module.css";
import { codeMention, foldersNear, type KnownLabels, NO_LABELS, runsOf } from "./answer-mentions.ts";
import { bareVideoPathsInText, decodeVideoSrc, RAW_VIDEO_PREFIX, rewriteHtmlVideos } from "./answer-video-html.ts";
import { AnswerBlock, type AnswerBlockReference, AnswerImage, AnswerLink } from "./contract.web.ts";
import { ANSWER_TAGS } from "./rows.ts";

/**
 * Draws an answer, GitHub's HTML among it; while streaming, only the block it grows in is treated as growing. One tree
 * while it is written and once it is done, so finishing keeps what the reader did (a scrolled code block, an open
 * `<details>`).
 */
export function AnswerMarkdown({ text, writing = false }: { readonly text: string; readonly writing?: boolean }) {
	const href = useLinkHref();
	const hasCustomImage = useComponent(AnswerImage) !== undefined;
	const hasCustomLink = useComponent(AnswerLink) !== undefined;
	const renderedText = useMemo(() => (hasCustomImage ? rewriteHtmlVideos(text) : text), [hasCustomImage, text]);
	// A new transform draws every block again: only when the host's link base or custom media hooks change.
	const urlTransform = useCallback<UrlTransform>(
		(url, kind, address) => addressOf(url, kind, address, href, hasCustomImage, hasCustomLink),
		[href, hasCustomImage, hasCustomLink],
	);
	return (
		<div className={styles.markdown} data-transcript-markdown="">
			{/* While written, no text: every code span would draw again per delta for folders a press can wait for. */}
			<AnswerText value={writing ? undefined : text}>
				<Markdown
					allowedTags={ANSWER_TAGS}
					breaks
					components={hasCustomImage ? COMPONENTS_WITH_IMAGE : COMPONENTS}
					text={renderedText}
					urlTransform={urlTransform}
					writing={writing}
				/>
			</AnswerText>
		</div>
	);
}

// The answer's text once written, for the folders it names near a relative path (`foldersNear`).
const AnswerText = createContext<string | undefined>(undefined);

// A link's words keep mentions and paths literal: the link is what they name.
const InLinkWords = createContext(false);

/**
 * Whether mentions and paths show as written here: in the block still growing (`@Anna` may become `@Anna Lee`), or in
 * a link's words.
 */
function useAsWritten(): boolean {
	const growing = useMarkdownBlockOpen();
	const inLink = use(InLinkWords);
	return growing || inLink;
}

type LinkHref = (path: string) => string;

const RAW_IMAGE_PREFIX = "/__answer_image?src=";
const RAW_LINK_PREFIX = "/__answer_link?href=";

function addressOf(
	url: string,
	kind: "link" | "image",
	address: string | null,
	href: LinkHref,
	allowCustomImage: boolean,
	allowCustomLink: boolean,
): string | null {
	if (allowCustomImage && kind === "image" && url.startsWith(RAW_VIDEO_PREFIX)) return url;
	// Only a web or mail address links by default; a `file:` link stays its words unless a plugin provides `AnswerLink`.
	if (address !== null) return linked(address, href);
	if (allowCustomImage && kind === "image") {
		const trimmed = url.trim();
		return trimmed === "" ? null : `${RAW_IMAGE_PREFIX}${encodeURIComponent(trimmed)}`;
	}
	if (allowCustomLink && kind === "link") {
		const trimmed = url.trim();
		return trimmed === "" ? null : `${RAW_LINK_PREFIX}${encodeURIComponent(trimmed)}`;
	}
	return null;
}

function decodePrefixed(value: string, prefix: string): string {
	if (!value.startsWith(prefix)) return value;
	try {
		return decodeURIComponent(value.slice(prefix.length));
	} catch {
		return value;
	}
}

function decodeImageSrc(src: string): string {
	return decodePrefixed(src, RAW_IMAGE_PREFIX);
}

function decodeLinkHref(href: string): string {
	return decodePrefixed(href, RAW_LINK_PREFIX);
}

const DefaultImageLink = imageLinks.image;

function AnswerImageSlot(props: MarkdownImageProps) {
	const Custom = useComponent(AnswerImage);
	const mentions = use(KnownMentionsContext);
	const growing = useMarkdownBlockOpen();
	const isVideoTag = props.src.startsWith(RAW_VIDEO_PREFIX);
	const isRawImage = props.src.startsWith(RAW_IMAGE_PREFIX);
	const decodedSrc = isVideoTag ? decodeVideoSrc(props.src) : isRawImage ? decodeImageSrc(props.src) : props.src;
	const fallback = isRawImage || isVideoTag ? props.alt : <DefaultImageLink {...props} />;
	if (Custom === undefined) return fallback;
	return (
		<Custom
			alt={props.alt}
			fallback={fallback}
			growing={growing}
			height={props.height}
			inLink={props.inLink}
			media={isVideoTag ? "video" : undefined}
			src={decodedSrc}
			title={props.title}
			where={mentions?.where}
			width={props.width}
		/>
	);
}

// A framing host takes the path and query, not the fragment. Without a link base, keep the original address.
function linked(address: string, href: LinkHref): string {
	const url = URL.parse(address);
	if (url?.origin !== location.origin) return address;
	const path = url.pathname + url.search;
	const under = href(path);
	return under === path ? address : under;
}

/** Start below the page title and stop at h6. */
const LEVEL = { 1: 2, 2: 3, 3: 4, 4: 5, 5: 6, 6: 6 } as const;

const SIZE = { 1: 4, 2: 5, 3: 6, 4: 6, 5: 6, 6: 6 } as const;

function AnswerHeading({ depth, children }: MarkdownHeadingProps) {
	const drawnChildren = useChips(children);
	return (
		<Heading level={LEVEL[depth]} size={SIZE[depth]} dir="auto">
			{drawnChildren}
		</Heading>
	);
}

/**
 * A web or mail address as Elanor's link; a local or `file:` one as its words by default, or passed to `AnswerLink`
 * when a plugin provides it.
 */
function AnswerLinkSlot(props: MarkdownLinkProps) {
	const Custom = useComponent(AnswerLink);
	const mentions = use(KnownMentionsContext);
	const growing = useMarkdownBlockOpen();
	const words = <InLinkWords value={true}>{props.children}</InLinkWords>;
	const isRawWeb = props.target.kind === "web" && props.target.href.startsWith(RAW_LINK_PREFIX);
	const fallback = props.target.kind === "web" && !isRawWeb ? <ElanorLink {...props}>{words}</ElanorLink> : words;
	if (Custom === undefined) return fallback;
	const rawHref = isRawWeb
		? decodeLinkHref(props.target.href)
		: props.target.kind === "web"
			? props.target.href
			: props.target.raw;
	const kind = props.target.kind === "web" && !isRawWeb ? "web" : "raw";
	return (
		<Custom
			fallback={fallback}
			growing={growing}
			href={rawHref}
			kind={kind}
			label={plainLinkText(props.children)}
			title={props.title ?? null}
			where={mentions?.where}
		>
			{words}
		</Custom>
	);
}

function plainLinkText(node: ReactNode): string {
	const parts: string[] = [];
	appendPlainText(node, parts);
	return parts.join("");
}

function appendPlainText(node: ReactNode, into: string[]): void {
	if (typeof node === "string" || typeof node === "number") {
		into.push(String(node));
		return;
	}
	if (Array.isArray(node)) {
		for (const child of node) appendPlainText(child, into);
		return;
	}
	if (!isValidElement(node)) return;
	const written = writtenOf(node);
	if (written !== undefined) {
		into.push(written);
		return;
	}
	if (node.type === AnswerCode) {
		into.push((node.props as MarkdownInlineCodeProps).code);
		return;
	}
	const props = node.props as { readonly "data-reveal"?: unknown; readonly children?: ReactNode };
	if (props["data-reveal"] === "hold") return;
	if (props.children !== undefined) appendPlainText(props.children, into);
}

const ElanorLink = markdownComponents.link;

function AnswerCode({ code }: MarkdownInlineCodeProps) {
	const mentions = use(KnownMentionsContext);
	const reads = useAsWritten() ? undefined : mentions;
	const labels = useSyncExternalStore(reads?.subscribe ?? NOT_FOLLOWED, () => reads?.labels() ?? NO_LABELS);
	const text = use(AnswerText);
	return reads === undefined ? <InlineCode>{code}</InlineCode> : codeOf(code, { where: reads.where, labels }, text);
}

// Highlight only after the block settles or the answer is committed. Highlighting complete lines in the
// growing block would repeat work on every delta until Elanor can color them incrementally.
function AnswerCodeBlock(props: MarkdownCodeBlockProps) {
	return <CodeBlock {...props} language={useMarkdownBlockOpen() ? null : props.language} />;
}

function AnswerMention({ name }: MarkdownMentionProps) {
	return `@${name}`;
}

function AnswerFileReference({ place, path }: MarkdownFileReferenceProps) {
	return `@${place}:${path}`;
}

const NOT_FOLLOWED = () => () => {};
const NO_NEARBY_FOLDERS: readonly string[] = [];

function withChips<Props extends MarkdownContentProps>(Part: ComponentType<Props>): ComponentType<Props> {
	return function WithChips(props: Props) {
		const children = useChips(props.children);
		return <Part {...props}>{children}</Part>;
	};
}

function withBlockChips<Props extends MarkdownContentProps>(Part: ComponentType<Props>): ComponentType<Props> {
	return function WithBlockChips(props: Props) {
		const CustomBlock = useComponent(AnswerBlock);
		const growing = useMarkdownBlockOpen();
		const mentions = use(KnownMentionsContext);
		const answerText = use(AnswerText);
		const follows = CustomBlock !== undefined && !growing ? mentions : undefined;
		const labels = useSyncExternalStore(follows?.subscribe ?? NOT_FOLLOWED, () => follows?.labels() ?? NO_LABELS);
		const children = useChips(props.children);
		const active = CustomBlock !== undefined && !growing;
		const split = useMemo(
			() => (active ? splitBeforeSubBlock(props.children, children) : undefined),
			[active, props.children, children],
		);
		const references = useMemo(
			() => (split === undefined ? NO_REFERENCES : collectBlockReferences(split.rawInline, labels, answerText)),
			[split, labels, answerText],
		);
		if (CustomBlock === undefined || growing || split === undefined || references.length === 0) {
			return <Part {...props}>{children}</Part>;
		}
		return (
			<Part {...props}>
				<CustomBlock growing={growing} references={references} where={mentions?.where}>
					{split.drawnInline}
				</CustomBlock>
				{split.drawnRest}
			</Part>
		);
	};
}

const NO_REFERENCES: readonly AnswerBlockReference[] = [];

/**
 * Splits a block's children before its first nested block element (such as a tight `<li>`'s nested `<ul>`/`<ol>` or a
 * loose `<li>`'s `<p>`), so a parent bullet's attached media renders right under its own phrasing and loose `<li>`s
 * leave phrasing collection to their inner `<p>`s.
 */
function splitBeforeSubBlock(
	rawChildren: ReactNode,
	drawnChildren: ReactNode,
): { readonly rawInline: ReactNode; readonly drawnInline: ReactNode; readonly drawnRest: ReactNode } {
	if (!Array.isArray(rawChildren) || !Array.isArray(drawnChildren) || rawChildren.length !== drawnChildren.length) {
		return isNestedBlockNode(rawChildren)
			? { rawInline: null, drawnInline: null, drawnRest: drawnChildren }
			: { rawInline: rawChildren, drawnInline: drawnChildren, drawnRest: null };
	}
	const blockIndex = rawChildren.findIndex(isNestedBlockNode);
	if (blockIndex === -1) {
		return { rawInline: rawChildren, drawnInline: drawnChildren, drawnRest: null };
	}
	return {
		rawInline: rawChildren.slice(0, blockIndex),
		drawnInline: drawnChildren.slice(0, blockIndex),
		drawnRest: drawnChildren.slice(blockIndex),
	};
}

const BLOCK_HTML_NAMES: ReadonlySet<string> = new Set([
	"blockquote",
	"details",
	"div",
	"dl",
	"figure",
	"hr",
	"li",
	"ol",
	"p",
	"pre",
	"table",
	"ul",
]);

function isNestedBlockNode(node: ReactNode): boolean {
	if (!isValidElement(node)) return false;
	if (
		node.type === AnswerParagraph ||
		node.type === AnswerListItem ||
		node.type === AnswerTableCell ||
		node.type === AnswerHeading ||
		node.type === AnswerCodeBlock ||
		node.type === markdownComponents.list ||
		node.type === markdownComponents.blockquote ||
		node.type === markdownComponents.table ||
		node.type === markdownComponents.details ||
		node.type === markdownComponents.thematicBreak ||
		node.type === markdownComponents.diagram
	) {
		return true;
	}
	if (typeof node.type === "function") {
		const maybeElement = node.props as Partial<MarkdownElementProps>;
		if (typeof maybeElement.name === "string" && BLOCK_HTML_NAMES.has(maybeElement.name)) return true;
	}
	return false;
}

function collectBlockReferences(
	rawInline: ReactNode,
	labels: KnownLabels,
	answerText: string | undefined,
): readonly AnswerBlockReference[] {
	const refs: AnswerBlockReference[] = [];
	const textBuffer: string[] = [];
	const flushText = () => {
		if (textBuffer.length === 0) return;
		const joined = textBuffer.join("");
		textBuffer.length = 0;
		for (const part of runsOf(joined, labels)) {
			if (part.kind === "mention") {
				refs.push({
					kind: "file-mention",
					type: part.known.type,
					subject: part.known.subject,
					label: part.known.label,
				});
			} else {
				for (const bare of bareVideoPathsInText(part.text)) {
					refs.push({
						kind: "path",
						path: bare.raw,
						label: bare.label,
						nearbyFolders: NO_NEARBY_FOLDERS,
					});
				}
			}
		}
	};

	const walk = (node: ReactNode): void => {
		if (node === null || node === undefined || typeof node === "boolean") return;
		if (typeof node === "string" || typeof node === "number") {
			textBuffer.push(String(node));
			return;
		}
		if (Array.isArray(node)) {
			for (const child of node) walk(child);
			return;
		}
		if (!isValidElement(node) || isNestedBlockNode(node)) return;

		const written = writtenOf(node);
		if (written !== undefined) {
			textBuffer.push(written);
			return;
		}
		const rawProps = node.props as { readonly "data-reveal"?: unknown; readonly children?: ReactNode };
		if (rawProps["data-reveal"] === "hold") return;
		if (node.type === "span" && node.key === "together") {
			if (typeof rawProps.children === "string") textBuffer.push(rawProps.children);
			return;
		}

		flushText();

		if (node.type === AnswerImageSlot || node.type === DefaultImageLink) {
			const imgProps = node.props as MarkdownImageProps;
			const src = imgProps.src.startsWith(RAW_VIDEO_PREFIX)
				? decodeVideoSrc(imgProps.src)
				: imgProps.src.startsWith(RAW_IMAGE_PREFIX)
					? decodeImageSrc(imgProps.src)
					: imgProps.src;
			refs.push({ kind: "explicit-media", src });
			return;
		}

		if (node.type === AnswerLinkSlot) {
			const linkProps = node.props as MarkdownLinkProps;
			const isRawWeb = linkProps.target.kind === "web" && linkProps.target.href.startsWith(RAW_LINK_PREFIX);
			if (isRawWeb || linkProps.target.kind === "local") {
				const rawHref = isRawWeb
					? decodeLinkHref((linkProps.target as { readonly href: string }).href)
					: (linkProps.target as { readonly raw: string }).raw;
				refs.push({
					kind: "link",
					href: rawHref,
					label: plainLinkText(linkProps.children),
				});
			}
			// Inspect link children only for nested explicit images/videos, never reading link label words as bare paths.
			collectExplicitMediaOnly(linkProps.children, refs);
			return;
		}

		if (node.type === AnswerCode) {
			const { code } = node.props as MarkdownInlineCodeProps;
			const found = codeMention(code, labels);
			if (found?.kind === "mention") {
				refs.push({
					kind: "file-mention",
					type: found.known.type,
					subject: found.known.subject,
					label: found.known.label,
				});
			} else if (found?.kind === "path") {
				const relative = !isFullPath(found.path) && !found.path.startsWith("~");
				const nearbyFolders =
					answerText !== undefined && relative ? foldersNear(answerText, code) : NO_NEARBY_FOLDERS;
				refs.push({
					kind: "path",
					path: found.path,
					label: found.label,
					nearbyFolders,
				});
			}
			return;
		}

		if (
			INLINE_WRAPPERS.has(node.type as ComponentType<MarkdownContentProps>) ||
			node.type === Fragment ||
			node.type === imageLinks.images ||
			node.type === markdownComponents.images ||
			node.type === markdownComponents.keyboard
		) {
			walk(rawProps.children);
			flushText();
			return;
		}

		// Raw inline HTML element (`<span>`, `<cite>`, `<code>`, etc.).
		if (rawProps.children !== undefined) {
			walk(rawProps.children);
			flushText();
		}
	};

	walk(rawInline);
	flushText();
	return refs;
}

function collectExplicitMediaOnly(node: ReactNode, into: AnswerBlockReference[]): void {
	if (node === null || node === undefined || typeof node !== "object") return;
	if (Array.isArray(node)) {
		for (const child of node) collectExplicitMediaOnly(child, into);
		return;
	}
	if (!isValidElement(node)) return;
	if (node.type === AnswerImageSlot || node.type === DefaultImageLink) {
		const imgProps = node.props as MarkdownImageProps;
		const src = imgProps.src.startsWith(RAW_VIDEO_PREFIX)
			? decodeVideoSrc(imgProps.src)
			: imgProps.src.startsWith(RAW_IMAGE_PREFIX)
				? decodeImageSrc(imgProps.src)
				: imgProps.src;
		into.push({ kind: "explicit-media", src });
		return;
	}
	const props = node.props as { readonly children?: ReactNode };
	if (props.children !== undefined) collectExplicitMediaOnly(props.children, into);
}

// A label can cross Elanor’s inline boundaries: in @Anna Lee, the mention node may end at Anna.
// Read adjacent text as one run, but never cross code, links or other nodes. Only @ text follows label changes.
function useChips(children: ReactNode): ReactNode {
	const mentions = use(KnownMentionsContext);
	const asWritten = useAsWritten();
	const pieces = mentions === undefined || asWritten ? undefined : piecesOf(children, []);
	const byLabel = pieces?.some((piece) => piece.kind !== "node" && piece.text.includes("@")) === true;
	const follows = byLabel ? mentions : undefined;
	const labels = useSyncExternalStore(follows?.subscribe ?? NOT_FOLLOWED, () => follows?.labels() ?? NO_LABELS);
	if (pieces === undefined || mentions === undefined) return children;
	return drawn(pieces, { where: mentions.where, labels }) ?? children;
}

type Piece =
	| { readonly kind: "text"; readonly text: string }
	| { readonly kind: "together"; readonly text: string; readonly element: ReactElement }
	| { readonly kind: "node"; readonly node: ReactNode };

function piecesOf(node: ReactNode, into: Piece[]): Piece[] {
	if (typeof node === "string" || typeof node === "number") into.push({ kind: "text", text: String(node) });
	else if (Array.isArray(node)) for (const child of node) piecesOf(child, into);
	else if (isValidElement(node)) into.push(elementPiece(node));
	else if (node !== null && node !== undefined && typeof node !== "boolean") into.push({ kind: "node", node });
	return into;
}

function elementPiece(element: ReactElement): Piece {
	const written = writtenOf(element);
	if (written !== undefined) return { kind: "text", text: written };
	// Elanor keeps the last two words in a span keyed `together` with a string child.
	// answer-markdown.stand-ins.test.tsx pins matching a label across this boundary.
	if (element.type === "span" && element.key === "together") {
		const { children } = element.props as { readonly children: string };
		return { kind: "together", text: children, element };
	}
	return { kind: "node", node: element };
}

function writtenOf(element: ReactElement): string | undefined {
	// SAFETY: an element of one of the answer's components has that component's props.
	if (element.type === AnswerMention) return AnswerMention(element.props as MarkdownMentionProps);
	if (element.type === AnswerFileReference) return AnswerFileReference(element.props as MarkdownFileReferenceProps);
	return undefined;
}

function drawn(pieces: readonly Piece[], mentions: AnswerMentions): ReactNode[] | undefined {
	const out: ReactNode[] = [];
	let found = false;
	let run: TextPiece[] = [];
	for (const [index, piece] of pieces.entries()) {
		if (piece.kind !== "node") {
			run.push(piece);
			continue;
		}
		found = drawRun(run, mentions, out) || found;
		run = [];
		out.push(<Fragment key={`n${index}`}>{piece.node}</Fragment>);
	}
	found = drawRun(run, mentions, out) || found;
	return found ? out : undefined;
}

type TextPiece = Exclude<Piece, { readonly kind: "node" }>;

// Split words at the start of Elanor’s last-two-words span. Keep each chip intact on the side where its text starts.
function drawRun(run: readonly TextPiece[], mentions: AnswerMentions, out: ReactNode[]): boolean {
	const text = run.map((piece) => piece.text).join("");
	const runs = runsOf(text, mentions.labels);
	if (runs.every((part) => part.kind === "words")) {
		for (const piece of run)
			out.push(piece.kind === "text" ? piece.text : cloneElement(piece.element, { key: `t${out.length}` }));
		return false;
	}
	const last = run.at(-1);
	const together = last?.kind === "together" ? last : undefined;
	const at = text.length - (together?.text.length ?? 0);
	const inside: ReactNode[] = [];
	let from = 0;
	for (const part of runs) {
		const to = from + part.text.length;
		if (part.kind === "words" && from < at && to > at) {
			out.push(text.slice(from, at));
			inside.push(text.slice(at, to));
		} else {
			(from < at ? out : inside).push(
				<Fragment key={`c${out.length}.${inside.length}`}>{runView(part, mentions)}</Fragment>,
			);
		}
		from = to;
	}
	if (together !== undefined && inside.length > 0)
		out.push(cloneElement(together.element, { key: `t${out.length}` }, ...inside));
	return true;
}

const AnswerParagraph = withBlockChips(markdownComponents.paragraph);
const AnswerListItem = withBlockChips(markdownComponents.listItem);
const AnswerTableCell = withBlockChips(markdownComponents.tableCell);
const AnswerStrong = withChips(markdownComponents.strong);
const AnswerEmphasis = withChips(markdownComponents.emphasis);
const AnswerStrikethrough = withChips(markdownComponents.strikethrough);
const AnswerSubscript = withChips(markdownComponents.subscript);
const AnswerSuperscript = withChips(markdownComponents.superscript);
const AnswerUnderline = withChips(markdownComponents.underline);
const AnswerHighlight = withChips(markdownComponents.highlight);
const AnswerSmall = withChips(markdownComponents.small);

const INLINE_WRAPPERS: ReadonlySet<ComponentType<MarkdownContentProps>> = new Set([
	AnswerStrong,
	AnswerEmphasis,
	AnswerStrikethrough,
	AnswerSubscript,
	AnswerSuperscript,
	AnswerUnderline,
	AnswerHighlight,
	AnswerSmall,
]);

/** What the answer draws differently from Elanor's defaults; a constant, so no block draws again for it. */
const COMPONENTS: Partial<MarkdownComponents> = {
	...imageLinks,
	heading: AnswerHeading,
	paragraph: AnswerParagraph,
	listItem: AnswerListItem,
	tableCell: AnswerTableCell,
	strong: AnswerStrong,
	emphasis: AnswerEmphasis,
	strikethrough: AnswerStrikethrough,
	subscript: AnswerSubscript,
	superscript: AnswerSuperscript,
	underline: AnswerUnderline,
	highlight: AnswerHighlight,
	small: AnswerSmall,
	link: AnswerLinkSlot,
	codeBlock: AnswerCodeBlock,
	inlineCode: AnswerCode,
	mention: AnswerMention,
	fileReference: AnswerFileReference,
};

const COMPONENTS_WITH_IMAGE: Partial<MarkdownComponents> = {
	...COMPONENTS,
	image: AnswerImageSlot,
};
