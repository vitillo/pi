// The HTML widgets plugin's own names, which its facets share: not its public API, so no other plugin imports them.

import type { JsonValue, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { FrameOrder } from "./comment-bridge.ts";
import type {
	CommentAnchor,
	CommentId,
	ErrorReport,
	FrameAnswer,
	FrameSeen,
	WidgetId,
	WidgetState,
} from "./contract.ts";
import { htmlWidgetsPlugin } from "./plugin.ts";

/** The widget route's path: below it, the widget's workspace, its id and the version's number. */
export const FRAME_PATH = htmlWidgetsPlugin.route("frame");

/**
 * The widget route's address of version `version` of `widget` from `workspace`: the target is in the path, so a sign-in
 * for the address (`WidgetKind.frame`'s URL) is one for that version only.
 */
export function framePath(workspace: WorkspaceId, widget: WidgetId, version: number): string {
	return `${FRAME_PATH}/${encodeURIComponent(workspace)}/${encodeURIComponent(widget)}/${version}`;
}

/**
 * The global `pi.state`'s module (`state-bridge.ts`, its code posted by the view) leaves its factory under, for the
 * inline bridge (`frame.ts`) to take and remove.
 */
export const STATE_GLOBAL = "__piWidgetState";

/** The global the comments' module (`comment-bridge.ts`) leaves its starter under, taken and removed likewise. */
export const COMMENTS_GLOBAL = "__piWidgetComments";

/** A sent or draft comment's words, for a frame to mark. */
export type CommentMark = { readonly comment: CommentId; readonly anchor: CommentAnchor };

/** A box in a frame's own CSS pixels. */
export type FrameRect = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

/** What a person has selected in a frame: the words, and where they are in it now. */
export type FrameSelection = { readonly anchor: CommentAnchor; readonly rect: FrameRect };

/** The `channel` field of every message a framed widget posts to the view showing it. */
export const BRIDGE_CHANNEL = "pi.html-widgets";

/** Read-only DOM element metadata captured from a modified contextmenu inside a framed widget. */
export type WidgetContextElement = {
	readonly tag: string;
	readonly id?: string;
	readonly className?: string;
	readonly selector: string;
	readonly text: string;
	readonly outerHTML: string;
	readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
};

/** Payload posted when a modified contextmenu fires inside a framed widget. */
export type WidgetContextMenuPayload = {
	readonly clientX: number;
	readonly clientY: number;
	readonly altKey: boolean;
	readonly ctrlKey: boolean;
	readonly shiftKey: boolean;
	readonly metaKey: boolean;
	readonly element: WidgetContextElement;
};

/**
 * What a framed widget posts (`frame.ts`'s script): an error it hit (`source`: its console's errors, an uncaught error
 * or rejection, a CSP violation), that it listens (`ready`), its answer to code it ran (what it returned as JSON text,
 * or what it threw), a value it sends to the agent, a change of its state (Chord Delta's ops, checked by the store),
 * its live value for the others (`pi.presence.set`, JSON text), a modified contextmenu event for host plugins, what the
 * person selected (`undefined`: nothing now), a click on a comment's marked words, the comments whose words it doesn't
 * show, or the place the person reads at (JSON text only the frame's module reads: the next frame gets it back).
 * Untrusted: the view checks each field.
 */
export type BridgeMessage =
	| { readonly kind: "error"; readonly report: ErrorReport }
	| { readonly kind: "ready" }
	| { readonly kind: "answer"; readonly answer: FrameAnswer }
	| { readonly kind: "send"; readonly id: string; readonly json: string }
	| { readonly kind: "change"; readonly id: string; readonly ops: unknown[] }
	| { readonly kind: "presence-set"; readonly json: string }
	| { readonly kind: "contextmenu"; readonly payload: WidgetContextMenuPayload }
	| { readonly kind: "selection"; readonly selection: FrameSelection | undefined }
	| { readonly kind: "comment-hit"; readonly comment: string }
	| { readonly kind: "comments-missing"; readonly comments: readonly string[] }
	| { readonly kind: "place"; readonly json: string };

/** The longest place a frame reports, as JSON text: the words in view, cut short (`reading-place.ts`). */
export const PLACE_MAX = 16 * 1024;

/**
 * One open frame as a framed widget sees it (`pi.presence`): who, whether it is this frame, whether it is in front, its
 * live value.
 */
export type PresentPerson = {
	readonly frame: string;
	readonly name: string;
	readonly person: string | undefined;
	readonly me: boolean;
	readonly since: number;
	readonly visible: boolean;
	readonly value: JsonValue;
};

/**
 * What the view posts to its framed widget: code to run, whether one of its sends was delivered, `pi.state`'s module
 * (once the bridge listens, before the state), the widget's state (each time it changes, and once the bridge listens),
 * who has it open with their live values (likewise), and whether one of its changes was applied (the revision that
 * holds it) or refused; and, for comments, their module (likewise once), the words to mark, words to
 * scroll to, and the place read in the frame before.
 */
export type ViewMessage =
	| { readonly channel: typeof BRIDGE_CHANNEL; readonly kind: "run"; readonly id: string; readonly code: string }
	| { readonly channel: typeof BRIDGE_CHANNEL; readonly kind: "state-module"; readonly code: string }
	| { readonly channel: typeof BRIDGE_CHANNEL; readonly kind: "comment-module"; readonly code: string }
	| ({ readonly channel: typeof BRIDGE_CHANNEL } & FrameOrder)
	| { readonly channel: typeof BRIDGE_CHANNEL; readonly kind: "presence"; readonly people: readonly PresentPerson[] }
	| ({ readonly channel: typeof BRIDGE_CHANNEL; readonly kind: "state" } & WidgetState)
	| {
			readonly channel: typeof BRIDGE_CHANNEL;
			readonly kind: "changed";
			readonly id: string;
			readonly ok: true;
			readonly revision: number;
	  }
	| {
			readonly channel: typeof BRIDGE_CHANNEL;
			readonly kind: "changed";
			readonly id: string;
			readonly ok: false;
			readonly error: string;
	  }
	| { readonly channel: typeof BRIDGE_CHANNEL; readonly kind: "sent"; readonly id: string; readonly ok: true }
	| {
			readonly channel: typeof BRIDGE_CHANNEL;
			readonly kind: "sent";
			readonly id: string;
			readonly ok: false;
			readonly error: string;
	  };

/** `text` safe inside a double-quoted attribute or an element of text the model reads: markup and quotes escaped. */
export function escaped(text: string): string {
	return text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * An element `name` the model reads, with `attributes` (each value escaped: names are chosen by people) and `body` (its
 * markup escaped, its quotes kept: a JSON value stays readable).
 */
export function tag(name: string, attributes: Readonly<Record<string, string>>, body: string): string {
	const said = Object.entries(attributes)
		.map(([key, value]) => `${key}="${escaped(value)}"`)
		.join(" ");
	const inside = body.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
	return `<${name} ${said}>${inside}</${name}>`;
}

/** Whether two reports of a frame say the same: its size and whether it is in front. */
export function sameSeen(a: FrameSeen, b: FrameSeen): boolean {
	return a.width === b.width && a.height === b.height && a.visible === b.visible;
}
