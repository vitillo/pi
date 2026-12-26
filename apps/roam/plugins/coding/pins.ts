// The coding app's pins and manual session order (target §20, "Sessions in lists"): the person's own marks on a
// session (`Pinned`, `SessionOrder`, `PinnedOrder`), and the Selection of the sessions they pinned below the rail's
// root, the rail's Pinned section. Shared by the server (serves all marks and the Selection) and the page (sets the
// marks, names the Selection); not in the plugin's contract: a third-party sidebar declares its own marks.

import { arr, bool, map, marked, num, str } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { codingPlugin } from "./plugin.ts";

/** Whether the person pinned a session (`pi.coding.pinned`); the fallback `false` is stored as no mark. */
export const Pinned = codingPlugin.mark("pinned", bool(), false);

/**
 * The person's manual order for an unpinned session within its level (`pi.coding.session-order`).
 * The fallback `0` is stored as no mark and sorts first (newest activity first), so newly started sessions land on
 * top of unpinned sessions while manually ordered ones (`> 0`, ascending) stay where the person placed them.
 */
export const SessionOrder = codingPlugin.mark("session-order", num({ min: 0 }), 0);

/**
 * The person's manual order for a pinned session in the Pinned section (`pi.coding.pinned-order`).
 * The fallback `0` is stored as no mark and sorts first (newest activity first), so newly pinned sessions land at the
 * top of Pinned while manually ordered ones (`> 0`, ascending) stay where the person placed them.
 */
export const PinnedOrder = codingPlugin.mark("pinned-order", num({ min: 0 }), 0);

/** Top-level rail item order per rail root workspace id (ordered item ids: `ThingId | WorkspaceId`). */
export type StoredTopLevelOrder = { [root: string]: string[] };

/** Maximum number of ids kept per rail root in `TopLevelOrder`. */
export const MAX_TOP_LEVEL_ORDER = 500;

/**
 * The person's manual order for top-level rail items (content things and places) per rail root
 * (`pi.coding.top-level-order`). Unlisted items keep their default order after ordered items.
 */
export const TopLevelOrder = codingPlugin.preference<StoredTopLevelOrder>("top-level-order", {
	version: 1,
	schema: map(arr(str({ min: 1, max: 100 }), { max: MAX_TOP_LEVEL_ORDER })),
	default: {},
});

/** The sessions anywhere below a workspace the person pinned, manual order first (`0` unordered at top), then newest activity. */
export const PinnedSessions = codingPlugin.selection("pinned-sessions", {
	kinds: [SessionWorkspace],
	depth: "below",
	where: marked(Pinned, true),
	sort: [
		{ by: "mark", mark: PinnedOrder.name, dir: "asc" },
		{ by: "touchedAt", dir: "desc" },
	],
});
