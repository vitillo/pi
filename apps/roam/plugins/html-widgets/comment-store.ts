// The comments on widgets, on the server (`CommentsStore`): keyed by (widget, comment), gone with the widget (the kind's
// `deleted` clears them). A thread is its first comment and its replies, one level deep. It checks no caller: the kind
// admits them and says whose comment a change may touch, but only a draft is ever edited or removed: a sent comment was
// read.

import {
	and,
	arr,
	bool,
	Caller,
	EpochMs,
	epochNow,
	epochPlus,
	eq,
	type FacetHost,
	int,
	invalid,
	json,
	method,
	nul,
	obj,
	opt,
	type PiRoamPrincipal,
	queries,
	query,
	str,
	type Tx,
	union,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import {
	COMMENTS_MAX,
	CommentAnchor,
	CommentId,
	CommentState,
	WidgetComment,
	WidgetId,
	WidgetVersion,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { htmlWidgetsPlugin } from "./plugin.ts";

/** Every widget's comments; their named query and every write. */
export const CommentsStore = htmlWidgetsPlugin.local("comment-store", {
	version: 1,
	params: {},
	members: {
		/** Widget `widget`'s comments, oldest first. */
		comments: queries(WidgetComment, { ofWidget: obj({ widget: WidgetId }) }),
		/** Starts a thread on widget `widget`; answers its id. Refused past `COMMENTS_MAX`. */
		start: method(
			obj({
				widget: WidgetId,
				anchor: union([CommentAnchor, nul()]),
				version: WidgetVersion,
				body: str(),
				author: Caller,
				authorName: str(),
				state: CommentState,
			}),
			obj({ comment: CommentId }),
		),
		/**
		 * Replies in the thread of `parent`, on its anchor; answers the reply's id. A reply that is no draft opens a
		 * resolved thread again.
		 */
		reply: method(
			obj({
				widget: WidgetId,
				parent: CommentId,
				body: str(),
				author: Caller,
				authorName: str(),
				state: CommentState,
			}),
			obj({ comment: CommentId }),
		),
		/** Comment `comment` of `widget` as stored; refused when it is gone. */
		get: method(obj({ widget: WidgetId, comment: CommentId }), WidgetComment),
		/** Changes what draft `comment` says, or removes it (no `body`); refused once it was sent. */
		changeDraft: method(obj({ widget: WidgetId, comment: CommentId, body: opt(str()) })),
		/** Resolves or opens `comment`'s whole thread but its drafts. */
		resolve: method(obj({ widget: WidgetId, comment: CommentId, resolved: bool() })),
		/** Opens `comments` (drafts sent), and the resolved threads they reply in. */
		open: method(obj({ widget: WidgetId, comments: arr(CommentId, { max: COMMENTS_MAX }) })),
		/** Removes every comment of `widget`. Safe to repeat. */
		clear: method(obj({ widget: WidgetId })),
	},
});

/** One row per comment. Index `by_time`: a widget's comments in the order they were written. */
const Comments = htmlWidgetsPlugin.table("comments", {
	version: 1,
	columns: {
		widget: WidgetId,
		comment: str<CommentId>(),
		parent: str(),
		anchor: json(union([CommentAnchor, nul()]), { version: 1 }),
		version: int(),
		body: str(),
		author: json(Caller, { version: 1 }),
		authorName: str(),
		at: EpochMs,
		state: str<CommentState>(),
	},
	key: ["widget", "comment"],
	indexes: { by_time: ["widget", "at"] },
});

/** Serves `CommentsStore` on `host`. */
export function serveComments(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(CommentsStore, (_params, self) => {
		const comments = self.table(Comments);
		const stored = async (tx: Tx, widget: WidgetId, comment: CommentId) => {
			const row = await tx.get(comments, { widget, comment });
			if (row === undefined) throw noComment(comment);
			return row;
		};
		/** Writes `row` as a new comment, just after the widget's newest one, so their order is kept. */
		const add = async (tx: Tx, row: Omit<WidgetComment, "comment" | "at"> & { readonly widget: WidgetId }) => {
			const last = query(Comments)
				.where((c) => eq(c.widget, row.widget))
				.orderBy((c) => c.at, "desc");
			const { items } = await tx.page(comments, last, COMMENTS_MAX);
			if (items.length === COMMENTS_MAX) {
				throw invalid("args", `html-widgets: a widget keeps at most ${COMMENTS_MAX} comments`, {
					message: messages.message("commentsFull"),
				});
			}
			const now = epochNow();
			const newest = items[0];
			const at = newest === undefined || now > newest.at ? now : epochPlus(newest.at, 1);
			const comment = uuidv7() as CommentId;
			tx.put(comments, { ...row, comment, at });
			return { comment };
		};
		/** Sets the state of thread `start` and its replies, but drafts: they stay their author's. */
		const setThread = async (tx: Tx, widget: WidgetId, start: CommentId, state: CommentState) => {
			const replies = query(Comments).where((c) => and(eq(c.widget, widget), eq(c.parent, start)));
			const thread = [await stored(tx, widget, start)];
			for await (const reply of tx.rows(comments, replies)) thread.push(reply);
			for (const row of thread)
				if (row.state !== "draft" && row.state !== state)
					tx.update(comments, { widget, comment: row.comment }, { state });
		};
		return {
			comments: self.queries(
				comments,
				{ map: ({ widget: _widget, ...row }) => row },
				{
					ofWidget: ({ widget }: { widget: WidgetId }) =>
						query(Comments)
							.where((c) => eq(c.widget, widget))
							.orderBy((c) => c.at, "asc"),
				},
			),
			start: (row, ctx) => self.tx((tx) => add(tx, { ...row, parent: "" }), ctx),
			reply: ({ widget, parent, ...said }, ctx) =>
				self.tx(async (tx) => {
					const answered = await stored(tx, widget, parent);
					const start = threadOf(answered);
					const { anchor, version } = answered;
					const made = await add(tx, { widget, parent: start, anchor, version, ...said });
					if (said.state === "open") await setThread(tx, widget, start, "open");
					return made;
				}, ctx),
			get: ({ widget, comment }, ctx) =>
				self.tx(async (tx) => {
					const { widget: _widget, ...row } = await stored(tx, widget, comment);
					return row;
				}, ctx),
			changeDraft: ({ widget, comment, body }, ctx) =>
				self.tx(async (tx) => {
					const row = await stored(tx, widget, comment);
					if (row.state !== "draft") {
						throw invalid("args", `html-widgets: comment ${comment} was sent already`, {
							message: messages.message("commentSent"),
						});
					}
					if (body !== undefined) {
						tx.update(comments, { widget, comment }, { body });
						return null;
					}
					// A draft thread's replies are its author's drafts too: they go with it.
					tx.deleteWhere(comments, (c) => and(eq(c.widget, widget), eq(c.parent, comment)));
					tx.delete(comments, { widget, comment });
					return null;
				}, ctx),
			resolve: ({ widget, comment, resolved }, ctx) =>
				self.tx(async (tx) => {
					const row = await stored(tx, widget, comment);
					await setThread(tx, widget, threadOf(row), resolved ? "resolved" : "open");
					return null;
				}, ctx),
			open: ({ widget, comments: sent }, ctx) =>
				self.tx(async (tx) => {
					for (const comment of sent) {
						const row = await tx.get(comments, { widget, comment });
						if (row?.state !== "draft") continue;
						tx.update(comments, { widget, comment }, { state: "open" });
						if (row.parent !== "") await setThread(tx, widget, threadOf(row), "open");
					}
					return null;
				}, ctx),
			clear: ({ widget }, ctx) =>
				self.tx(async (tx) => {
					tx.deleteWhere(comments, (c) => eq(c.widget, widget));
					return null;
				}, ctx),
		};
	});
}

/** The comment that starts `row`'s thread: itself, or the one it answers (a stored parent is a comment's id). */
function threadOf({ comment, parent }: Pick<WidgetComment, "comment" | "parent">): CommentId {
	return parent === "" ? comment : (parent as CommentId);
}

/** The refusal of a comment the widget doesn't have, or that the caller doesn't see. */
export function noComment(comment: CommentId) {
	return invalid("args", `html-widgets: no comment ${comment}`, { message: messages.message("noComment") });
}
