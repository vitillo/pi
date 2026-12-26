// A person's comments on a widget in a session's transcript (`WidgetComments`), the body of their message: the transcript
// draws the bubble and whose it is, this draws the widget's chip and version, then each comment with the words it is
// about.

import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Text } from "@earendil-works/elanor-react";
import { thingMentionType } from "@earendil-works/pi-roam/v1/mentions";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { type EntryRendererProps, MessageMention } from "@earendil-works/pi-roam/v1/web/transcript";
import { useMemo } from "react";
import { type WidgetCommentsData, WidgetKind } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./widgets.module.css";

/** The widget kind's mention type: a widget's chip. */
const WIDGET_MENTION = thingMentionType(WidgetKind).name;

/** A person's comments on a widget (see the file's head). */
export function WidgetCommentsBody({ entry, session }: EntryRendererProps<WidgetCommentsData>) {
	const { t } = useMessages(messages);
	const { widget, name, version, comments } = entry.data;
	const subject = useMemo(() => ({ workspace: session, thing: widget }), [session, widget]);
	return (
		<div className={styles.send} data-html-widgets-sent-comments={comments.length}>
			<div className={styles.sendFrom}>
				<MessageMention label={name} subject={subject} type={WIDGET_MENTION} />
				<span className={styles.sendVersion}>
					{t("version", version)} · {t("sentComments", comments.length)}
				</span>
			</div>
			<ul className={styles.sentList}>
				{comments.map(({ comment, quote, body }) => (
					<li className={styles.sentItem} key={comment}>
						<Text className={styles.quote}>{quote === "" ? t("wholeWidget") : quote}</Text>
						<div className={styles.body}>
							<Markdown text={body} />
						</div>
					</li>
				))}
			</ul>
		</div>
	);
}
