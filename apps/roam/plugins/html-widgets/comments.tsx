// The comments on a widget beside its frame (`CommentsPanel`): the form a comment is written in, the threads (each the
// words it is about, its comments and replies) and Send, which delivers all of the person's drafts to the session's
// agent as one message, so a reader comments as they read and sends once. The panel is the view's own, outside the
// widget's frame: what is being written stays while a new version loads. Enter adds a comment, with Ctrl or Command it
// also sends.

import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, IconButton, Text, TextArea } from "@earendil-works/elanor-react";
import { type Context, uuidv7 } from "@earendil-works/pi-roam/v1";
import {
	type Access,
	CheckIcon,
	CloseIcon,
	DeleteIcon,
	EditIcon,
	ErrorLine,
	ReplyIcon,
	UndoIcon,
	useAction,
	useMe,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { TimeAgo } from "@earendil-works/pi-roam/v1/web/sessions";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { COMMENT_MAX, type CommentAnchor, type CommentId, type WidgetComment, type WidgetKind } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./widgets.module.css";

/** A widget's Read, as the panel calls it. */
type Read = Access<typeof WidgetKind.contract, "read">;

/** What a new comment is about: words of the widget, or (`null`) the whole of it. */
export type CommentTarget = { readonly anchor: CommentAnchor | null };

/** A thread: the comment that starts it and its replies, oldest first. */
type Thread = { readonly start: WidgetComment; readonly replies: readonly WidgetComment[] };

/** `comments` (oldest first) as threads, in the order they were started. */
function threadsOf(comments: readonly WidgetComment[]): Thread[] {
	const replies = Map.groupBy(comments, ({ parent }) => parent);
	return (replies.get("") ?? []).map((start) => ({ start, replies: replies.get(start.comment) ?? [] }));
}

/** The panel (see the file's head). */
export function CommentsPanel({
	comments,
	read,
	version,
	target,
	active,
	missing,
	onTarget,
	onShow,
	onClose,
}: {
	readonly comments: readonly WidgetComment[];
	readonly read: Read;
	/** The version shown, which a new comment is written on. */
	readonly version: number;
	/** What the comment being written is about; none is being written without it. */
	readonly target: CommentTarget | undefined;
	/** The thread looked at. */
	readonly active: CommentId | undefined;
	/** The comments whose words the frame doesn't show. */
	readonly missing: ReadonlySet<string>;
	readonly onTarget: (target: CommentTarget | undefined) => void;
	/** Shows a comment's words in the widget. */
	readonly onShow: (comment: WidgetComment) => void;
	readonly onClose: () => void;
}) {
	const { t } = useMessages(messages);
	const sending = useAction(read);
	const [resolvedShown, setResolvedShown] = useState(false);
	const drafts = comments.filter(({ state }) => state === "draft").length;
	const threads = threadsOf(comments);
	const resolved = threads.filter(({ start }) => start.state === "resolved");
	const send = () => void sending.run((ctx) => read.sendComments({ requestId: uuidv7() }, ctx));
	const card = (thread: Thread) => (
		<ThreadCard
			active={thread.start.comment === active}
			gone={missing.has(thread.start.comment)}
			key={thread.start.comment}
			onSend={send}
			onShow={onShow}
			read={read}
			thread={thread}
		/>
	);
	return (
		<aside aria-label={t("comments")} className={styles.panel} data-html-widgets-comments={comments.length}>
			<header className={styles.panelHead}>
				<Text>{t("comments")}</Text>
				<IconButton
					aria-label={t("closeComments")}
					data-html-widgets-comments-close=""
					hierarchy="tertiary"
					onClick={onClose}
				>
					<CloseIcon />
				</IconButton>
			</header>
			<div className={styles.threads}>
				{target === undefined ? (
					<div className={styles.hint}>
						<Text className={styles.faded}>{t("commentHint")}</Text>
						<Button
							data-html-widgets-comment-whole=""
							density="compact"
							hierarchy="secondary"
							onClick={() => onTarget({ anchor: null })}
						>
							{t("commentWhole")}
						</Button>
					</div>
				) : (
					<div className={styles.thread}>
						<Quote anchor={target.anchor} />
						<CommentForm
							about={target}
							label={t("commentLabel")}
							onClose={() => onTarget(undefined)}
							onSave={(body, ctx) => read.comment({ anchor: target.anchor, version, body }, ctx)}
							onSend={send}
							read={read}
							submit={t("add")}
						/>
					</div>
				)}
				{threads.filter(({ start }) => start.state !== "resolved").map(card)}
				{resolved.length === 0 ? null : (
					<Button
						aria-expanded={resolvedShown}
						className={styles.resolved}
						data-html-widgets-resolved={resolved.length}
						density="compact"
						hierarchy="tertiary"
						onClick={() => setResolvedShown((shown) => !shown)}
					>
						{t("resolvedComments", resolved.length)}
					</Button>
				)}
				{resolvedShown ? resolved.map(card) : null}
			</div>
			{drafts === 0 ? null : (
				<footer className={styles.panelFoot}>
					<Button data-html-widgets-comments-send={drafts} disabled={sending.pending} onClick={send}>
						{t("sendComments", drafts)}
					</Button>
				</footer>
			)}
			<ErrorLine text={sending.error} />
		</aside>
	);
}

/** The words a comment is about, or that it is about the whole widget. */
function Quote({ anchor }: { readonly anchor: CommentAnchor | null }) {
	const { t } = useMessages(messages);
	return <Text className={styles.quote}>{anchor === null ? t("wholeWidget") : anchor.quote}</Text>;
}

/** A thread: its words (pressed, shown in the widget), its comments, and Reply and Resolve once it was sent. */
function ThreadCard({
	thread: { start, replies },
	read,
	active,
	gone,
	onShow,
	onSend,
}: {
	readonly thread: Thread;
	readonly read: Read;
	readonly active: boolean;
	readonly gone: boolean;
	readonly onShow: (comment: WidgetComment) => void;
	readonly onSend: () => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction(read);
	const [replying, setReplying] = useState(false);
	const card = useRef<HTMLElement>(null);
	// Its marked words were clicked in the widget: brought into the panel's view.
	useEffect(() => {
		if (active) card.current?.scrollIntoView({ block: "nearest" });
	}, [active]);
	const resolved = start.state === "resolved";
	return (
		<article
			className={styles.thread}
			data-active={active || undefined}
			data-html-widgets-thread={start.comment}
			data-state={start.state}
			ref={card}
		>
			{start.anchor === null ? (
				<Quote anchor={null} />
			) : (
				<button
					aria-label={`${t("showPassage")}: ${start.anchor.quote}`}
					className={styles.show}
					onClick={() => onShow(start)}
					type="button"
				>
					<Quote anchor={start.anchor} />
				</button>
			)}
			{gone && !resolved ? (
				<Text className={styles.faded} data-html-widgets-comment-gone="">
					{t("passageGone")}
				</Text>
			) : null}
			{[start, ...replies].map((comment) => (
				<Said comment={comment} key={comment.comment} onSend={onSend} read={read} />
			))}
			{replying ? (
				<CommentForm
					label={t("replyLabel")}
					onClose={() => setReplying(false)}
					onSave={(body, ctx) => read.reply({ comment: start.comment, body }, ctx)}
					onSend={onSend}
					read={read}
					submit={t("add")}
				/>
			) : start.state === "draft" ? null : (
				<div className={styles.actions}>
					<Button
						className={styles.quiet}
						data-html-widgets-reply=""
						density="compact"
						hierarchy="tertiary"
						onClick={() => setReplying(true)}
					>
						<ReplyIcon />
						{t("reply")}
					</Button>
					<Button
						className={styles.quiet}
						data-html-widgets-resolve={resolved ? "reopen" : "resolve"}
						density="compact"
						disabled={action.pending}
						hierarchy="tertiary"
						onClick={() =>
							void action.run((ctx) => read.resolveComment({ comment: start.comment, resolved: !resolved }, ctx))
						}
					>
						{resolved ? <UndoIcon /> : <CheckIcon />}
						{resolved ? t("reopen") : t("resolve")}
					</Button>
				</div>
			)}
			<ErrorLine text={action.error} />
		</article>
	);
}

/** One comment: who wrote it and when, what it says as Markdown; a draft is its author's to edit and remove. */
function Said({
	comment: { comment, author, authorName, at, state, body },
	read,
	onSend,
}: {
	readonly comment: WidgetComment;
	readonly read: Read;
	readonly onSend: () => void;
}) {
	const { t } = useMessages(messages);
	const me = useMe();
	const action = useAction(read);
	const [editing, setEditing] = useState(false);
	const mine = me?.kind === "person" && author.kind === "person" && author.person === me.person;
	if (editing)
		return (
			<CommentForm
				initial={body}
				label={t("commentLabel")}
				onClose={() => setEditing(false)}
				onSave={(next, ctx) => read.editComment({ comment, body: next }, ctx)}
				onSend={onSend}
				read={read}
				submit={t("save")}
			/>
		);
	return (
		<div className={styles.said} data-author={author.kind} data-html-widgets-comment={comment}>
			<div className={styles.saidHead}>
				<Text className={styles.who}>{author.kind === "person" ? (mine ? t("you") : authorName) : t("agent")}</Text>
				<Text className={styles.faded}>{state === "draft" ? t("draft") : <TimeAgo at={at} />}</Text>
				{state === "draft" ? (
					<span className={styles.own}>
						<IconButton
							aria-label={t("edit")}
							data-html-widgets-comment-edit=""
							hierarchy="tertiary"
							onClick={() => setEditing(true)}
						>
							<EditIcon />
						</IconButton>
						<IconButton
							aria-label={t("remove")}
							data-html-widgets-comment-remove=""
							disabled={action.pending}
							hierarchy="tertiary"
							onClick={() => void action.run((ctx) => read.removeComment({ comment }, ctx))}
						>
							<DeleteIcon />
						</IconButton>
					</span>
				) : null}
			</div>
			<div className={styles.body}>
				<Markdown text={body} />
			</div>
			<ErrorLine text={action.error} />
		</div>
	);
}

/**
 * The form a comment, a reply or an edit is written in: Enter saves it (Shift+Enter starts a line), with Ctrl or Command
 * every draft is sent too. Refused, the words stay. `about` changed (other words selected) takes the keyboard back to
 * what was being written.
 */
function CommentForm({
	label,
	submit,
	initial = "",
	about,
	read,
	onSave,
	onSend,
	onClose,
}: {
	readonly label: string;
	readonly submit: string;
	readonly initial?: string;
	readonly about?: CommentTarget;
	readonly read: Read;
	readonly onSave: (body: string, ctx: Context) => Promise<unknown>;
	readonly onSend: () => void;
	readonly onClose: () => void;
}) {
	const { t } = useMessages(messages);
	const action = useAction(read);
	const [text, setText] = useState(initial);
	const area = useRef<HTMLTextAreaElement>(null);
	useEffect(() => {
		// Read, so that other words selected run this again.
		void about;
		area.current?.focus();
	}, [about]);
	const blank = text.trim() === "";
	const save = async (thenSend: boolean) => {
		if (blank || action.pending) return;
		const done = await action.run((ctx) => onSave(text.trim(), ctx));
		if (done.kind !== "done") return;
		onClose();
		if (thenSend) onSend();
	};
	const pressed = (event: KeyboardEvent) => {
		if (event.nativeEvent.isComposing) return;
		if (event.key === "Escape") {
			event.stopPropagation();
			onClose();
		}
		if (event.key !== "Enter" || event.shiftKey) return;
		event.preventDefault();
		void save(event.ctrlKey || event.metaKey);
	};
	return (
		<div className={styles.form} data-html-widgets-comment-form="">
			<TextArea
				aria-label={label}
				data-html-widgets-comment-text=""
				enterKeyHint="done"
				maxLength={COMMENT_MAX}
				onKeyDown={pressed}
				onValueChange={(value: string) => setText(value)}
				placeholder={label}
				ref={area}
				value={text}
			/>
			<Text className={`${styles.faded} ${styles.keys}`}>{t("commentKeys")}</Text>
			<div className={styles.actions}>
				<Button
					data-html-widgets-comment-add=""
					density="compact"
					disabled={blank || action.pending}
					onClick={() => void save(false)}
				>
					{submit}
				</Button>
				<Button className={styles.quiet} density="compact" hierarchy="tertiary" onClick={onClose}>
					{t("cancel")}
				</Button>
			</div>
			<ErrorLine text={action.error} />
		</div>
	);
}
