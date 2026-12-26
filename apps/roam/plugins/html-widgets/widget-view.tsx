// The widget kind's view: a version in its sandboxed frame, under a bar that steps through the versions.
// The frame follows new versions while the newest is shown. Text selected in the widget offers Comment beside it; the
// comments show in a panel next to the frame (`comments.tsx`).

import { Button, IconButton, Text } from "@earendil-works/elanor-react";
import {
	ChatBubbleIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	ErrorIcon,
	type ThingViewProps,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useMemo, useState } from "react";
import { CommentsPanel, type CommentTarget } from "./comments.tsx";
import type { CommentAnchor, WidgetComment, WidgetKind } from "./contract.ts";
import { messages } from "./messages.ts";
import type { CommentMark, FrameSelection } from "./own.ts";
import { type FrameComments, FramedWidget } from "./widget-frame.tsx";
import type { ShownVersion } from "./widget-route.ts";
import styles from "./widgets.module.css";

/**
 * What the view reads: the newest version, its errors, the widget's state, who has it open and its comments, in the
 * hold's first answer.
 */
export const WIDGET_READ = ["newest", "errors", "widgetState", "present", "comments"] as const;

/** No comment's words missing: one value. */
const NONE_MISSING: ReadonlySet<string> = new Set();

/** The widget view (`WidgetView`). */
export function WidgetScreen({
	workspace,
	thing,
	held,
	route,
}: ThingViewProps<typeof WidgetKind, typeof WIDGET_READ, ShownVersion>) {
	const { t } = useMessages(messages);
	const { newest, errors: reported, widgetState: state, present, comments } = held.data;
	const read = held.can.read;
	// A version past the newest (an address from elsewhere, a widget written again) shows the newest.
	const shown = route.value === "newest" || route.value >= newest.version ? newest.version : route.value;
	const go = (version: number) => route.go(version === newest.version ? "newest" : version);
	const errors = shown === newest.version && reported.version === newest.version ? reported.errors.length : 0;
	const [panel, setPanel] = useState(false);
	const [selection, setSelection] = useState<FrameSelection>();
	const [target, setTarget] = useState<CommentTarget>();
	const [active, setActive] = useState<WidgetComment["comment"]>();
	const [reveal, setReveal] = useState<{ readonly anchor: CommentAnchor }>();
	const [missing, setMissing] = useState(NONE_MISSING);
	const looked = comments.find(({ comment }) => comment === active);
	const marks = useMemo(() => marksOf(comments), [comments]);
	const framed: FrameComments = {
		marks,
		active: target === undefined ? (looked?.anchor ?? null) : target.anchor,
		reveal,
		onSelection: setSelection,
		onHit: (hit) => {
			// The frame's word for one of the marks: any other id opens nothing.
			const comment = marks.find((mark) => mark.comment === hit)?.comment;
			if (comment === undefined) return;
			setActive(comment);
			setPanel(true);
		},
		onMissing: (gone) => setMissing(gone.length === 0 ? NONE_MISSING : new Set(gone)),
	};
	const drafts = comments.filter((comment) => comment.state === "draft").length;
	const threads = comments.filter((comment) => comment.parent === "" && comment.state !== "resolved").length;
	return (
		<div className={styles.view} data-html-widgets-view={shown}>
			<div className={styles.bar}>
				<IconButton
					aria-label={t("version", shown - 1)}
					data-html-widgets-older=""
					disabled={shown <= 1}
					onClick={() => go(shown - 1)}
				>
					<ChevronLeftIcon />
				</IconButton>
				<Text data-html-widgets-version={shown}>{t("version", shown)}</Text>
				<IconButton
					aria-label={t("version", shown + 1)}
					data-html-widgets-newer=""
					disabled={shown >= newest.version}
					onClick={() => go(shown + 1)}
				>
					<ChevronRightIcon />
				</IconButton>
				{shown === newest.version ? null : (
					<Button
						className={styles.newest}
						data-html-widgets-newest=""
						density="compact"
						hierarchy="tertiary"
						onClick={() => go(newest.version)}
					>
						<span className={styles.full}>{t("goToNewest")}</span>
						<span className={styles.short}>{t("newest")}</span>
					</Button>
				)}
				{errors === 0 ? null : (
					<Text className={styles.errors} data-html-widgets-errors={errors}>
						<ErrorIcon />
						{t("errors", errors)}
					</Text>
				)}
				{read === undefined ? null : (
					<Button
						aria-expanded={panel}
						className={styles.commentsToggle}
						data-html-widgets-comments-toggle={threads}
						density="compact"
						hierarchy="tertiary"
						onClick={() => setPanel((open) => !open)}
					>
						<ChatBubbleIcon />
						{threads === 0 ? t("comments") : `${t("comments")} (${threads})`}
						{drafts === 0 ? null : <span className={styles.unsent}>{t("unsentComments", drafts)}</span>}
					</Button>
				)}
			</div>
			{read === undefined ? null : (
				<div className={styles.beside}>
					<div className={styles.stage}>
						<FramedWidget
							className={styles.fill}
							comments={framed}
							present={present}
							read={read}
							state={state}
							version={shown}
							widget={thing}
							workspace={workspace}
						/>
						{selection === undefined ? null : (
							<Button
								className={styles.offer}
								data-html-widgets-comment-offer=""
								density="compact"
								onClick={() => {
									setTarget({ anchor: selection.anchor });
									setSelection(undefined);
									setPanel(true);
								}}
								style={beside(selection)}
							>
								<ChatBubbleIcon />
								{t("comment")}
							</Button>
						)}
					</div>
					{panel ? (
						<CommentsPanel
							active={active}
							comments={comments}
							missing={missing}
							onClose={() => {
								setPanel(false);
								setTarget(undefined);
								setActive(undefined);
							}}
							onShow={(comment) => {
								setActive(comment.comment);
								if (comment.anchor !== null) setReveal({ anchor: comment.anchor });
							}}
							onTarget={setTarget}
							read={read}
							target={target}
							version={shown}
						/>
					) : null}
				</div>
			)}
		</div>
	);
}

/** The words a frame marks: each thread's but the resolved ones'. */
function marksOf(comments: readonly WidgetComment[]): CommentMark[] {
	return comments.flatMap(({ comment, parent, anchor, state }) =>
		parent === "" && anchor !== null && state !== "resolved" ? [{ comment, anchor }] : [],
	);
}

/** Where Comment stands over the frame: under what is selected, inside the frame's edges. */
function beside({ rect }: FrameSelection) {
	return {
		insetBlockStart: `clamp(0.25rem, ${rect.y + rect.height}px + 0.5rem, 100% - 2.75rem)`,
		left: `clamp(4rem, ${rect.x + rect.width / 2}px, 100% - 4rem)`,
	};
}
