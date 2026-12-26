// A version of a widget in its sandboxed frame, as the widget view draws it.
// The one-time address is asked again for each version shown, and again when the frame loads a second time (its pane
// moved, which reloads an iframe, or the widget reloaded itself): an address is good for one load. A refused one shows
// its words, never another version's frame. The bridge's messages are taken from that frame alone and are untrusted
// (`bridge-message.ts`). Each reported text goes once per frame, in batches. The frame loaded now is linked to the
// server while it is open (`open-frame.ts`); a value the widget sends (`pi.send`) goes to the widget's `send`, and the
// bridge is told whether it was delivered.
// The widget's state (`pi.state`) goes into the frame once its bridge listens and again at each change (Chord's deltas
// on the hold, the value whole across the frame's boundary); a change the frame makes goes to the widget's
// `changeState`, and the bridge is told the revision that holds it, or why it was refused. Chord sends the state that
// holds a change before the change's answer, and a frame shown a value holding a change it still has on top would show
// it twice (an append, a splice): a value waits only for the frame's changes sent before it came, and once their
// answers came the frame hears their `changed` first, then that value (the newest so released). Changes sent later
// don't hold it, so a frame changing all the time still sees others' values about one round trip late.
// The comments' module goes into the frame as `pi.state`'s does, then the words to mark at each change; what the person
// selects or clicks there comes back to the view (`FrameComments`), untrusted as every message of the frame's.
// Each frame says where the person reads in it, and the next one (a new version, a reload) is given that place, so the
// words they were reading stay where they were.

import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { reportError } from "@earendil-works/pi-roam/v1";
import { type Access, ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { bridgeMessage, withinSend } from "./bridge-message.ts";
import { COMMENT_SCRIPT } from "./comment-bridge.generated.ts";
import {
	CONTEXT_MAX,
	type CommentAnchor,
	ERRORS_MAX,
	type ErrorReport,
	HEADING_MAX,
	type PresentRow,
	QUOTE_MAX,
	type WidgetId,
	type WidgetKind,
	type WidgetState,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { useOpenFrame } from "./open-frame.ts";
import {
	BRIDGE_CHANNEL,
	type BridgeMessage,
	type CommentMark,
	type FrameSelection,
	type PresentPerson,
	type ViewMessage,
} from "./own.ts";
import { STATE_SCRIPT } from "./state-bridge.generated.ts";
import styles from "./widgets.module.css";

/** The comments as a frame shows them, and what the person does there. */
export type FrameComments = {
	/** The words to mark; the same array while nothing changed. */
	readonly marks: readonly CommentMark[];
	/** The words looked at: a new comment's, or the thread's. */
	readonly active: CommentAnchor | null;
	/** Words to scroll to: a new object for each time. */
	readonly reveal: { readonly anchor: CommentAnchor } | undefined;
	/** What is selected now; `undefined` for nothing, also once another frame loads. */
	readonly onSelection: (selection: FrameSelection | undefined) => void;
	/** A comment's marked words were clicked. */
	readonly onHit: (comment: string) => void;
	/** The comments whose words the frame doesn't show. */
	readonly onMissing: (comments: readonly string[]) => void;
};

/**
 * What a framed widget gets: where it is seen from, the widget, its Read, its state, its comments, and the version to
 * show.
 */
export type FramedWidgetProps = {
	readonly workspace: WorkspaceId;
	readonly widget: WidgetId;
	readonly read: Access<typeof WidgetKind.contract, "read">;
	readonly state: WidgetState;
	readonly present: readonly PresentRow[];
	readonly comments: FrameComments;
	readonly version: number;
	readonly className?: string;
};

/**
 * One loaded frame's changes by number (`url`: the address it loaded): how many were sent, the first ones all answered
 * (`answered`), those answered out of order past them (`early`), and the values waiting, each for the changes sent
 * before it came (`until`).
 */
type Flight = {
	readonly url: string | undefined;
	sent: number;
	answered: number;
	readonly early: Set<number>;
	held: { readonly value: WidgetState; readonly until: number }[];
};

/** How much of the widget's text a comment keeps, as the frame cuts it. */
const LIMITS = { quote: QUOTE_MAX, context: CONTEXT_MAX, heading: HEADING_MAX };

/** How long a frame gathers errors before it reports them: a widget failing in a loop sends one call a second. */
const REPORT_MS = 1_000;

/**
 * One ask of a version's address: a new object for each read, version shown and reload, so a return to a version, or a
 * frame loaded again, asks anew.
 */
type Request = { readonly read: FramedWidgetProps["read"]; readonly version: number; readonly reload: number };

/** What a frame's address answered, for the request it was asked by: the address, or why there is none. */
type Loaded = {
	readonly request: Request;
	readonly answer:
		| { readonly kind: "url"; readonly url: string }
		| { readonly kind: "failed"; readonly error: string };
};

/**
 * Version `version` of a widget in its sandboxed frame: nothing while its address is asked, its words where the address
 * was refused (never another version's frame under this version's label).
 */
export function FramedWidget({
	workspace,
	widget,
	read,
	state,
	present,
	comments,
	version,
	className,
}: FramedWidgetProps) {
	const { t } = useMessages(messages);
	const frame = useRef<HTMLIFrameElement>(null);
	const [loaded, setLoaded] = useState<Loaded>();
	// Of the widget: held while an address or a report is out. A new version's address is asked at once, the one before
	// dropped, and each report goes (`overlap`).
	const action = useAction(read);
	const run = useEffectEvent(action.overlap);
	// A version's one-time address, asked again whenever the version shown changes, also back to one shown before (its
	// address was used). `read` is one snapshot per grant.
	// Bumped when the frame loads its address a second time: the address was used by its first load.
	const [reload, setReload] = useState(0);
	const request = useMemo((): Request => ({ read, version, reload }), [read, version, reload]);
	useEffect(() => {
		let current = true;
		void run((ctx) => request.read.frame({ version: request.version }, ctx)).then((answer) => {
			if (!current) return;
			setLoaded({ request, answer: answer.kind === "done" ? { kind: "url", url: answer.value.url } : answer });
		});
		return () => {
			current = false;
		};
	}, [request]);
	// The answer to the request asked now; an earlier request's, also for this same version, stays undrawn.
	const answer = loaded?.request === request ? loaded.answer : undefined;
	const url = answer?.kind === "url" ? answer.url : undefined;
	// Whether the bridge of the frame loaded now listens: asks wait for it.
	const [listening, setListening] = useState<string>();
	const opened = useOpenFrame({
		workspace,
		widget,
		version,
		url,
		element: frame,
		listening: url !== undefined && listening === url,
	});
	const { answered } = opened;
	/** Posts to the bridge of window `from` and no other: a frame loaded since gets no reply to what it never asked. */
	const replyTo = (from: MessageEventSource) => (message: ViewMessage) => {
		if (frame.current?.contentWindow === from) frame.current.contentWindow.postMessage(message, "*");
	};
	// A send goes to the widget; the bridge that sent it hears whether it was delivered (another version or a reload
	// since hears nothing).
	const deliver = useEffectEvent((id: string, json: string, from: MessageEventSource) => {
		const reply = replyTo(from);
		if (!withinSend(json)) {
			reply({ channel: BRIDGE_CHANNEL, kind: "sent", id, ok: false, error: "html-widgets: the value is too long" });
			return;
		}
		void run((ctx) => read.send({ version, json, requestId: id }, ctx)).then((done) => {
			reply(
				done.kind === "done"
					? { channel: BRIDGE_CHANNEL, kind: "sent", id, ok: true }
					: { channel: BRIDGE_CHANNEL, kind: "sent", id, ok: false, error: done.error },
			);
		});
	});
	// `pi.state`'s module into the frame whose bridge listens, once (it came with this plugin's bundle, cached), then the
	// state: once it listens, and at every change.
	const ready = url !== undefined && listening === url;
	useEffect(() => {
		if (!ready) return;
		const module: ViewMessage = { channel: BRIDGE_CHANNEL, kind: "state-module", code: STATE_SCRIPT };
		frame.current?.contentWindow?.postMessage(module, "*");
	}, [ready]);
	// The comments' module, once; the words to mark, once it listens and at every change; words to scroll to, each once.
	const { marks, active, reveal } = comments;
	useEffect(() => {
		if (!ready) return;
		const module: ViewMessage = { channel: BRIDGE_CHANNEL, kind: "comment-module", code: COMMENT_SCRIPT };
		frame.current?.contentWindow?.postMessage(module, "*");
	}, [ready]);
	useEffect(() => {
		if (!ready) return;
		const message: ViewMessage = { channel: BRIDGE_CHANNEL, kind: "comment-marks", marks, active, limits: LIMITS };
		frame.current?.contentWindow?.postMessage(message, "*");
	}, [ready, marks, active]);
	// The place read in the frame before, once: what a frame reports after it is the next one's.
	const place = useRef<string>(undefined);
	useEffect(() => {
		if (!ready || place.current === undefined) return;
		const message: ViewMessage = { channel: BRIDGE_CHANNEL, kind: "place", json: place.current };
		frame.current?.contentWindow?.postMessage(message, "*");
	}, [ready]);
	useEffect(() => {
		if (reveal === undefined) return;
		const message: ViewMessage = { channel: BRIDGE_CHANNEL, kind: "comment-reveal", anchor: reveal.anchor };
		frame.current?.contentWindow?.postMessage(message, "*");
	}, [reveal]);
	const heardComments = useEffectEvent(
		(message: Extract<BridgeMessage, { readonly kind: "selection" | "comment-hit" | "comments-missing" }>) => {
			if (message.kind === "selection") comments.onSelection(message.selection);
			else if (message.kind === "comment-hit") comments.onHit(message.comment);
			else comments.onMissing(message.comments);
		},
	);
	// Another frame: nothing is selected in it, and it says anew which words it doesn't show.
	useEffect(() => {
		if (url === undefined) return;
		return () => {
			heardComments({ kind: "selection", selection: undefined });
			heardComments({ kind: "comments-missing", comments: [] });
		};
	}, [url]);
	// The loaded frame's changes (a frame loaded since starts anew, never waiting for its predecessor's answers).
	const flights = useRef<Flight>(undefined);
	const flightOf = useEffectEvent((): Flight => {
		const kept = flights.current;
		if (kept !== undefined && kept.url === url) return kept;
		const fresh: Flight = { url, sent: 0, answered: 0, early: new Set(), held: [] };
		flights.current = fresh;
		return fresh;
	});
	const postState = useEffectEvent((value: WidgetState) => {
		const message: ViewMessage = { channel: BRIDGE_CHANNEL, kind: "state", ...value };
		frame.current?.contentWindow?.postMessage(message, "*");
	});
	useEffect(() => {
		if (!ready) return;
		const now = flightOf();
		// Of the values waiting for the same changes only the newest can go: it takes the place of the one before.
		const last = now.held.at(-1);
		if (now.answered < now.sent && last?.until === now.sent)
			now.held[now.held.length - 1] = { value: state, until: last.until };
		else if (now.answered < now.sent) now.held.push({ value: state, until: now.sent });
		else {
			now.held = [];
			postState(state);
		}
	}, [ready, state]);
	// Who has it open, this frame marked, into the frame whose bridge listens: once it does, and at every change.
	const own = opened.frame;
	useEffect(() => {
		if (!ready) return;
		const people = present.map(
			({ frame: id, by, name, since, visible, value }): PresentPerson => ({
				frame: id,
				name,
				person: by.kind === "person" ? by.person : undefined,
				me: id === own,
				since,
				visible,
				value,
			}),
		);
		const message: ViewMessage = { channel: BRIDGE_CHANNEL, kind: "presence", people };
		frame.current?.contentWindow?.postMessage(message, "*");
	}, [ready, present, own]);
	const presentValue = useEffectEvent((json: string) => opened.present(json));
	// A change of the frame's goes to the widget; the bridge that made it hears the revision that holds it, or why not,
	// then the latest value if one waited for the answer.
	const change = useEffectEvent((id: string, ops: unknown[], from: MessageEventSource) => {
		const reply = replyTo(from);
		const now = flightOf();
		const number = ++now.sent;
		void run((ctx) => read.changeState({ ops }, ctx)).then((done) => {
			reply(
				done.kind === "done"
					? { channel: BRIDGE_CHANNEL, kind: "changed", id, ok: true, revision: done.value.revision }
					: { channel: BRIDGE_CHANNEL, kind: "changed", id, ok: false, error: done.error },
			);
			now.early.add(number);
			while (now.early.delete(now.answered + 1)) now.answered += 1;
			// The newest value whose changes were all answered goes; the older ones it replaces with it.
			const released = now.held.findLastIndex(({ until }) => until <= now.answered);
			if (released < 0 || flights.current !== now) return;
			const { value } = now.held[released]!;
			now.held.splice(0, released + 1);
			postState(value);
		});
	});
	// The bridge: messages from this frame's window only, reported for the version it loaded.
	useEffect(() => {
		if (url === undefined) return;
		const sent = new Set<string>();
		let queued: ErrorReport[] = [];
		let timer: ReturnType<typeof setTimeout> | undefined;
		const flush = () => {
			timer = undefined;
			const errors = queued.slice(0, ERRORS_MAX);
			queued = [];
			void run((ctx) => read.report({ version, errors }, ctx)).then((reported) => {
				if (reported.kind === "failed")
					reportError("html-widgets: a widget's errors were not reported", reported.error);
			});
		};
		const heard = (event: MessageEvent) => {
			if (event.source === null || event.source !== frame.current?.contentWindow) return;
			const message = bridgeMessage(event.data);
			switch (message?.kind) {
				case undefined:
					return;
				case "ready":
					setListening(url);
					return;
				case "answer":
					answered(message.answer);
					return;
				case "send":
					deliver(message.id, message.json, event.source);
					return;
				case "change":
					change(message.id, message.ops, event.source);
					return;
				case "presence-set":
					presentValue(message.json);
					return;
				case "selection":
				case "comment-hit":
				case "comments-missing":
					heardComments(message);
					return;
				case "place":
					place.current = message.json;
					return;
				case "contextmenu": {
					const iframe = frame.current;
					if (iframe === null) return;
					iframe.dispatchEvent(
						new CustomEvent("pi:widget-contextmenu", {
							bubbles: true,
							composed: true,
							detail: {
								workspace,
								widget,
								version,
								...message.payload,
							},
						}),
					);
					return;
				}
				case "error":
					if (sent.has(message.report.text) || sent.size >= ERRORS_MAX) return;
					sent.add(message.report.text);
					queued.push(message.report);
					timer ??= setTimeout(flush, REPORT_MS);
			}
		};
		window.addEventListener("message", heard);
		return () => {
			window.removeEventListener("message", heard);
			// What the frame hit before it went (another version, its view gone) is still the widget's.
			if (timer !== undefined) {
				clearTimeout(timer);
				flush();
			}
		};
	}, [read, version, url, answered, workspace, widget]);
	// Its loads: the first is the address's; a second (a moved pane, the widget reloading itself) finds the address
	// used, so a new one is asked.
	const loads = useRef(0);
	useEffect(() => {
		if (url !== undefined) loads.current = 0;
	}, [url]);
	const framed = () => {
		loads.current += 1;
		if (loads.current > 1) setReload((n) => n + 1);
	};
	if (answer === undefined)
		return <div className={`${styles.frame} ${className ?? ""}`} data-html-widgets-loading="" />;
	if (answer.kind === "failed") return <ErrorLine text={answer.error} />;
	return (
		<iframe
			className={`${styles.frame} ${className ?? ""}`}
			data-html-widgets-frame={version}
			data-html-widgets-widget={widget}
			data-html-widgets-workspace={workspace}
			key={answer.url}
			onLoad={framed}
			ref={frame}
			referrerPolicy="no-referrer"
			// The route's CSP sandboxes it too; the attribute keeps it sandboxed should a proxy drop the header.
			sandbox="allow-scripts allow-modals"
			src={answer.url}
			title={t("frameTitle")}
		/>
	);
}
