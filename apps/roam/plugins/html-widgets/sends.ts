// A widget's send on the server (`WidgetKind.send`, `pi.send` in a widget): what an open frame sent, delivered to the
// main agent of the session the widget lives in, by the person whose frame sent it. Who sent it is the call's principal
// (the person's signed-in link), never anything the widget says; their Send on the session's agent is held through the
// delivery, so a Send withdrawn meanwhile stops it. The value is JSON of a bounded depth, kept as its compact text (one
// text for the model and the transcript, whatever spacing or duplicate keys the widget sent). It is placed as the
// server through the sessions plugin's `SessionControl` as an input of the widget's own entry kind (`WidgetSend`),
// which the plugin's renderer draws; the model reads the person's sender block, then the send in a `widget-send` block
// naming the widget. A person's comments on a widget (`WidgetKind.sendComments`) go the same way, all their drafts as one
// input of an entry kind of their own (`WidgetComments`), which the model reads in a `widget-comments` block.

import {
	type Ctx,
	forbidden,
	type Host,
	invalid,
	type KindName,
	type PiRoamPrincipal,
	sessionOf,
	until,
	type Watchable,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { callerKey, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { SAID_MAX, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	type SentComment,
	type WidgetComment,
	WidgetComments,
	type WidgetCommentsData,
	type WidgetId,
	WidgetSend,
	type WidgetSendData,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { escaped, tag } from "./own.ts";

/** Where a send goes and what it reads: the widget as its caller sees it, and the objects the kind's factory got. */
export type SendTarget = {
	/** The server's host: the send is delivered as the server, which alone `SessionControl` admits. */
	readonly host: Pick<Host<PiRoamPrincipal>, "root">;
	readonly workspace: WorkspaceId;
	readonly widget: WidgetId;
	/** What the caller gets where they see the widget (`Gives`' answers): whether it lives there, and its name. */
	readonly given: Watchable<Readonly<Record<string, { readonly depth: number; readonly name: string }>>>;
	/** The workspace kind of where they see it (`WorkspaceKindOf`): whether that is a session. */
	readonly place: Watchable<KindName | null>;
};

/**
 * Delivers what a frame of widget `widget` sent (`pi.send`) to the main agent of the session the widget lives in, by the
 * person who sent it: refused as `delivered` refuses, and for a value that is no JSON.
 */
export async function sent(
	target: SendTarget,
	{ version, json, requestId }: { readonly version: number; readonly json: string; readonly requestId: string },
	ctx: Ctx<PiRoamPrincipal>,
): Promise<null> {
	const { widget } = target;
	const value = compactJson(json);
	return delivered(
		target,
		requestId,
		(name) => {
			const data: WidgetSendData = { widget, name, version, json: value };
			return {
				text: tag("widget-send", { widget, name, version: String(version) }, value),
				entry: { kind: WidgetSend.kind, data },
			};
		},
		ctx,
	);
}

/**
 * Delivers `drafts`, the calling person's comments on widget `widget`, to the main agent of the session the widget lives
 * in as that person's one message: refused as `delivered` refuses, and past an input's bound.
 */
export async function sentComments(
	target: SendTarget,
	{
		version,
		drafts,
		requestId,
	}: { readonly version: number; readonly drafts: readonly WidgetComment[]; readonly requestId: string },
	ctx: Ctx<PiRoamPrincipal>,
): Promise<null> {
	const { widget } = target;
	return delivered(
		target,
		`comments:${requestId}`,
		(name) => {
			const data: WidgetCommentsData = { widget, name, version, comments: drafts.map(sentOf) };
			const text = commentsText(data);
			if (text.length > SAID_MAX) {
				throw invalid("args", `html-widgets: the comments read as ${text.length} characters; at most ${SAID_MAX}`, {
					message: messages.message("commentsTooLong"),
				});
			}
			return { text, entry: { kind: WidgetComments.kind, data } };
		},
		ctx,
	);
}

/** A draft as the agent reads it. */
function sentOf({ comment, parent, anchor, body }: WidgetComment): SentComment {
	const said = { comment, quote: anchor?.quote ?? "", heading: anchor?.heading ?? "", body };
	return parent === "" ? said : { ...said, reply: true };
}

/**
 * What the model reads of comments: one element naming the widget, a comment each with the words it is about and what
 * it says, all escaped.
 */
function commentsText({ widget, name, version, comments }: WidgetCommentsData): string {
	const lines = comments.map(({ comment, quote, heading, body, reply }) => {
		const attributes = [
			`id="${escaped(comment)}"`,
			...(heading === "" ? [] : [`under="${escaped(heading)}"`]),
			...(reply === true ? [`reply="true"`] : []),
		].join(" ");
		const quoted = quote === "" ? "" : `\n<quote>${escaped(quote)}</quote>`;
		return `<comment ${attributes}>${quoted}\n<text>${escaped(body)}</text>\n</comment>`;
	});
	const attributes = `widget="${escaped(widget)}" name="${escaped(name)}" version="${version}"`;
	return `<widget-comments ${attributes}>\n${lines.join("\n")}\n</widget-comments>`;
}

/** An input as a send places it: what the model reads, and the entry the transcript draws. */
type Placed =
	| { readonly text: string; readonly entry: { readonly kind: typeof WidgetSend.kind; readonly data: WidgetSendData } }
	| {
			readonly text: string;
			readonly entry: { readonly kind: typeof WidgetComments.kind; readonly data: WidgetCommentsData };
	  };

/**
 * Places the input `make` gives for the widget's name as the calling person's message to the main agent of the session
 * the widget lives in: refused for anyone but a person, for a widget that lives in no session (or is seen from elsewhere
 * than where it lives), and for a person who may not send to that session's agents.
 */
async function delivered(
	{ host, workspace, widget, given, place }: SendTarget,
	requestId: string,
	make: (name: string) => Placed,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<null> {
	const principal = ctx.principal;
	if (principal?.kind !== "person") throw forbidden("html-widgets: only a person sends to the agent");
	// Living in `workspace` itself, not coming down to it from above, and that a session.
	const answers = await until(given, () => true, ctx);
	const answer = Object.hasOwn(answers, widget) ? answers[widget] : undefined;
	if (answer?.depth !== 0 || (await until(place, () => true, ctx)) !== SessionWorkspace.name)
		throw invalid("args", "html-widgets: this widget lives in no session seen here", {
			message: messages.message("noSession"),
		});
	const session = sessionOf(workspace);
	const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(principal) });
	// Held until the input is placed: Send withdrawn meanwhile (`null`: not let in on the agent thing) stops it.
	const lost = new AbortController();
	const watching = new AbortController();
	try {
		const sends = (answer: { readonly ticks: readonly string[] } | null) => answer?.ticks.includes("send") === true;
		// Its first answer once loaded (`undefined` until then), as `terminals/locations.ts` waits for it.
		if (!sends(await until(access.answer, (now) => now !== undefined, ctx))) throw mayNotSend();
		void until(access.answer, (now) => !sends(now), withAbortSignal(watching.signal, ctx)).then(
			() => lost.abort(),
			// The watch ended: the session's access is gone; else the delivery is over and stopped watching.
			() => {
				if (!watching.signal.aborted) lost.abort();
			},
		);
		const { text, entry } = make(answer.name);
		await host.root(
			async (root) =>
				(await root.get(SessionControl, { session })).send(
					{
						text,
						author: { kind: "person", person: principal.person, name: principal.name },
						entry,
						// Per widget: one widget's send never passes for another's with the same id.
						requestId: `${widget}:${requestId}`,
						whenBusy: "followUp",
					},
					root,
				),
			withAbortSignal(lost.signal, ctx),
		);
	} catch (error) {
		if (lost.signal.aborted) throw mayNotSend();
		throw error;
	} finally {
		watching.abort();
		access.release();
	}
	return null;
}

/** The refusal of a person who may not send to the session's agent. */
function mayNotSend() {
	return forbidden("html-widgets: you may not send to this session's agent", {
		message: messages.message("mayNotSend"),
	});
}

/** The deepest a sent value nests: deeper JSON is refused (laid out, it would outgrow what the transcript draws). */
const SEND_DEPTH_MAX = 32;

/**
 * `json` as compact JSON text: refused when it is no JSON or nests deeper than `SEND_DEPTH_MAX` (a trust boundary: the
 * widget's text).
 */
function compactJson(json: string): string {
	let value: unknown;
	try {
		value = JSON.parse(json);
	} catch {
		throw invalid("args", "html-widgets: a send is JSON");
	}
	if (depthOf(value) > SEND_DEPTH_MAX) {
		throw invalid("args", `html-widgets: a send nests at most ${SEND_DEPTH_MAX} deep`);
	}
	return JSON.stringify(value);
}

/** How deep `value` nests: 0 for a scalar, one more per array or object around the deepest part (no recursion). */
function depthOf(value: unknown): number {
	let deepest = 0;
	const open: [unknown, number][] = [[value, 0]];
	for (let next = open.pop(); next !== undefined; next = open.pop()) {
		const [part, depth] = next;
		if (typeof part !== "object" || part === null) continue;
		deepest = Math.max(deepest, depth + 1);
		if (deepest > SEND_DEPTH_MAX) return deepest;
		for (const child of Array.isArray(part) ? part : Object.values(part)) open.push([child, depth + 1]);
	}
	return deepest;
}
