// What a framed widget's bridge posts, as the view takes it (`frame.ts` writes it): a trust boundary, every field
// checked. Values past their bounds are no message, or an answer that says so, so that no call waits on them.

import { checkValue } from "@earendil-works/pi-roam/v1";
import {
	type AskId,
	COMMENTS_MAX,
	CommentAnchor,
	ERROR_MAX,
	PRESENCE_MAX,
	RUN_VALUE_MAX,
	SEND_MAX,
	STATE_OPS_MAX,
} from "./contract.ts";
import { BRIDGE_CHANNEL, type BridgeMessage, type FrameRect, PLACE_MAX, type WidgetContextMenuPayload } from "./own.ts";

/** A message from a framed widget as the bridge sends it, or `undefined` for anything else. */
export function bridgeMessage(data: unknown): BridgeMessage | undefined {
	if (typeof data !== "object" || data === null) return undefined;
	const message = data as Record<string, unknown>;
	if (message.channel !== BRIDGE_CHANNEL) return undefined;
	switch (message.kind) {
		case "error": {
			if (typeof message.text !== "string" || message.text === "") return undefined;
			const kind = message.source === "console" || message.source === "blocked" ? message.source : "uncaught";
			return { kind: "error", report: { kind, text: message.text.slice(0, ERROR_MAX) } };
		}
		case "ready":
			return { kind: "ready" };
		case "answer":
			// The id is the frame's text: the hub settles only an ask of that frame with it (`frames.ts`).
			return isId(message.id) && typeof message.ok === "boolean"
				? answerOf(message.id as AskId, message)
				: undefined;
		case "send":
			if (!isId(message.id) || typeof message.json !== "string" || message.json === "") return undefined;
			return { kind: "send", id: message.id, json: message.json };
		case "change":
			// The ops themselves are the store's to check (Delta's validator, the state's bound): here their count.
			if (!isId(message.id) || !Array.isArray(message.ops)) return undefined;
			if (message.ops.length === 0 || message.ops.length > STATE_OPS_MAX) return undefined;
			return { kind: "change", id: message.id, ops: message.ops };
		case "presence-set":
			// The JSON itself is the server's to parse.
			if (typeof message.json !== "string" || message.json === "" || message.json.length > PRESENCE_MAX)
				return undefined;
			return { kind: "presence-set", json: message.json };
		case "contextmenu": {
			const payload = contextMenuOf(message);
			return payload === undefined ? undefined : { kind: "contextmenu", payload };
		}
		case "selection": {
			if (message.anchor === null) return { kind: "selection", selection: undefined };
			const rect = rectOf(message.rect);
			if (rect === undefined || checkValue(CommentAnchor, message.anchor) !== undefined) return undefined;
			// Checked against its schema just above.
			return { kind: "selection", selection: { anchor: message.anchor as CommentAnchor, rect } };
		}
		case "comment-hit":
			return isId(message.comment) ? { kind: "comment-hit", comment: message.comment } : undefined;
		case "comments-missing":
			if (!Array.isArray(message.comments) || message.comments.length > COMMENTS_MAX) return undefined;
			return { kind: "comments-missing", comments: message.comments.filter(isId) };
		case "place":
			if (typeof message.json !== "string" || message.json === "" || message.json.length > PLACE_MAX)
				return undefined;
			return { kind: "place", json: message.json };
		default:
			return undefined;
	}
}

/** A box as a frame says it, or `undefined` for anything else. */
function rectOf(value: unknown): FrameRect | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const box = value as Record<string, unknown>;
	const x = finiteNumber(box.x);
	const y = finiteNumber(box.y);
	const width = finiteNumber(box.width);
	const height = finiteNumber(box.height);
	if (x === undefined || y === undefined || width === undefined || height === undefined) return undefined;
	return { x, y, width, height };
}

function finiteNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function contextMenuOf(message: Record<string, unknown>): WidgetContextMenuPayload | undefined {
	const clientX = finiteNumber(message.clientX);
	const clientY = finiteNumber(message.clientY);
	if (clientX === undefined || clientY === undefined) return undefined;
	if (typeof message.element !== "object" || message.element === null) return undefined;
	const el = message.element as Record<string, unknown>;
	if (typeof el.tag !== "string" || el.tag === "" || typeof el.selector !== "string") return undefined;
	const rect = rectOf(el.rect);
	if (rect === undefined) return undefined;
	return {
		clientX,
		clientY,
		altKey: Boolean(message.altKey),
		ctrlKey: Boolean(message.ctrlKey),
		shiftKey: Boolean(message.shiftKey),
		metaKey: Boolean(message.metaKey),
		element: {
			tag: el.tag.slice(0, 40),
			...(typeof el.id === "string" && el.id !== "" ? { id: el.id.slice(0, 120) } : {}),
			...(typeof el.className === "string" && el.className !== "" ? { className: el.className.slice(0, 300) } : {}),
			selector: el.selector.slice(0, 400),
			text: typeof el.text === "string" ? el.text.slice(0, 500) : "",
			outerHTML: typeof el.outerHTML === "string" ? el.outerHTML.slice(0, 4000) : "",
			rect,
		},
	};
}

/** An answer to ask `id`: what its code returned, or what it threw; a value past `RUN_VALUE_MAX` says so. */
function answerOf(id: AskId, message: Record<string, unknown>): BridgeMessage | undefined {
	if (message.ok === false) {
		const error = typeof message.error === "string" ? message.error.slice(0, ERROR_MAX) : "";
		return { kind: "answer", answer: { id, ok: false, error } };
	}
	if (message.json === undefined) return { kind: "answer", answer: { id, ok: true } };
	if (typeof message.json !== "string") return undefined;
	if (message.json.length > RUN_VALUE_MAX) {
		const error = `The value is ${message.json.length} characters of JSON; at most ${RUN_VALUE_MAX}`;
		return { kind: "answer", answer: { id, ok: false, error } };
	}
	return { kind: "answer", answer: { id, ok: true, json: message.json } };
}

/** The longest id an ask or a send has: an ask's is the server's (`AskId`), a send's the bridge's. */
const ID_MAX = 64;

/** Whether `value` is an id as the bridge and the server make them. */
function isId(value: unknown): value is string {
	return typeof value === "string" && value !== "" && value.length <= ID_MAX;
}

/** Whether a send's JSON text is within `SEND_MAX`: the bridge refuses a longer one before it posts. */
export function withinSend(json: string): boolean {
	return json.length <= SEND_MAX;
}
