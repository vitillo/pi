// Unit tests for manual session ordering (`rail-order.ts`): sorting (new/unordered sessions on top newest-first,
// manually ordered sessions ascending unaffected by `touchedAt`, inert sessions always last), drop target index math,
// and minimal-write / midpoint / rebalance planning.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ChildRow, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { MAX_TOP_LEVEL_ORDER, Pinned, PinnedOrder, SessionOrder } from "../pins.ts";
import {
	applyPendingOrder,
	dropTargetIndex,
	ORDER_STEP,
	type OrderEntry,
	orderOf,
	planReorder,
	planTopLevelReorder,
	sortSessions,
	sortTopLevelItems,
	TOP_LEVEL_SESSIONS_SLOT,
} from "../rail-order.ts";

const A = ids.workspace("s-a");
const B = ids.workspace("s-b");
const C = ids.workspace("s-c");
const D = ids.workspace("s-d");

function sessionChild(
	workspace: WorkspaceId,
	touchedAt: number,
	order?: number,
	inert = false,
	opts: { pinned?: boolean; pinnedOrder?: number } = {},
): ChildRow {
	const marks: Record<string, string | number | boolean> = {};
	if (order !== undefined) marks[SessionOrder.name] = order;
	if (opts.pinned) marks[Pinned.name] = true;
	if (opts.pinnedOrder !== undefined) marks[PinnedOrder.name] = opts.pinnedOrder;
	return {
		workspace,
		kind: SessionWorkspace.name,
		name: workspace,
		leaf: true,
		presence: inert
			? { kind: "inert" }
			: {
					kind: "present",
					touchedAt: ids.epochMs(touchedAt),
					attention: "none",
					summary: null,
					access: { private: false, count: 0, elevated: 0 },
					marks,
				},
	};
}

describe("rail-order", () => {
	it("reads positive finite mark ranks and treats missing/zero/invalid values as 0", () => {
		assert.equal(orderOf({}, SessionOrder.name), 0);
		assert.equal(orderOf({ [SessionOrder.name]: 0 }, SessionOrder.name), 0);
		assert.equal(orderOf({ [SessionOrder.name]: -5 }, SessionOrder.name), 0);
		assert.equal(orderOf({ [SessionOrder.name]: Number.NaN }, SessionOrder.name), 0);
		assert.equal(orderOf({ [SessionOrder.name]: "1000" }, SessionOrder.name), 0);
		assert.equal(orderOf({ [SessionOrder.name]: 1500 }, SessionOrder.name), 1500);
	});

	it("sorts new/unordered sessions on top newest-first, manual sessions ascending, and inert sessions last", () => {
		const children = [
			sessionChild(D, 999, undefined, true), // inert — must sort last
			sessionChild(A, 500, 2000), // manually ordered #2, newer activity than B
			sessionChild(B, 100, 1000), // manually ordered #1, older activity than A
			sessionChild(C, 200), // newly created (unordered: 0) — must sort on top of ordered sessions
		];
		assert.deepEqual(
			sortSessions(children).map((row) => row.workspace),
			[C, B, A, D],
		);
	});

	it("keeps multiple unordered sessions sorted newest-first above manually ordered ones", () => {
		const children = [
			sessionChild(A, 100, 1000),
			sessionChild(B, 200),
			sessionChild(C, 400),
			sessionChild(D, 300, 500),
		];
		assert.deepEqual(
			sortSessions(children).map((row) => row.workspace),
			[C, B, D, A],
		);
	});

	it("sorts pinned sessions above unpinned sessions within a level, each by its own order mark then activity", () => {
		const children = [
			sessionChild(D, 900), // newest unpinned
			sessionChild(A, 100, 1000, false, { pinned: true, pinnedOrder: 2000 }), // pinned #2
			sessionChild(B, 50, 2000, false, { pinned: true, pinnedOrder: 1000 }), // pinned #1
			sessionChild(C, 200, undefined, false, { pinned: true }), // newly pinned (PinnedOrder 0) -> top of pinned
		];
		assert.deepEqual(
			sortSessions(children).map((row) => row.workspace),
			[C, B, A, D],
		);
	});

	it("applies optimistic pending overrides for both SessionOrder and PinnedOrder and returns original when unused", () => {
		const rows = [sessionChild(A, 300, 1000), sessionChild(B, 200, 2000), sessionChild(C, 100, 3000)];
		assert.equal(applyPendingOrder(rows, undefined), rows);
		assert.equal(applyPendingOrder(rows, new Map([[D, 500]])), rows);
		const reordered = applyPendingOrder(rows, new Map([[C, 500]]));
		assert.deepEqual(
			reordered.map((r) => r.workspace),
			[C, A, B],
		);

		const pinned = [
			sessionChild(A, 300, undefined, false, { pinned: true, pinnedOrder: 1000 }),
			sessionChild(B, 200, undefined, false, { pinned: true, pinnedOrder: 2000 }),
		];
		assert.equal(applyPendingOrder(pinned, undefined, PinnedOrder.name), pinned);
		const reorderedPinned = applyPendingOrder(pinned, new Map([[B, 500]]), PinnedOrder.name);
		assert.deepEqual(
			reorderedPinned.map((r) => r.workspace),
			[B, A],
		);
	});

	it("computes exact drop target indices and ignores no-op drops", () => {
		const list = [A, B, C, D];
		// Moving down
		assert.equal(dropTargetIndex(list, A, C, "before"), 1);
		assert.equal(dropTargetIndex(list, A, C, "after"), 2);
		assert.equal(dropTargetIndex(list, A, D, "after"), 3);
		// Moving up
		assert.equal(dropTargetIndex(list, D, A, "before"), 0);
		assert.equal(dropTargetIndex(list, D, B, "before"), 1);
		assert.equal(dropTargetIndex(list, D, B, "after"), 2);
		// No-ops: dropping onto self or immediately adjacent to current slot
		assert.equal(dropTargetIndex(list, B, B, "before"), undefined);
		assert.equal(dropTargetIndex(list, B, A, "after"), undefined);
		assert.equal(dropTargetIndex(list, B, C, "before"), undefined);
	});

	it("snapshots all rows on the first reorder of an unordered list", () => {
		const rows: OrderEntry[] = [
			{ id: A, order: 0 },
			{ id: B, order: 0 },
			{ id: C, order: 0 },
		];
		assert.deepEqual(planReorder(rows, C, 0), [
			{ id: C, order: ORDER_STEP },
			{ id: A, order: 2 * ORDER_STEP },
			{ id: B, order: 3 * ORDER_STEP },
		]);
	});

	it("writes only a single midpoint mark when neighbours are already strictly ordered", () => {
		const rows: OrderEntry[] = [
			{ id: A, order: 1000 },
			{ id: B, order: 2000 },
			{ id: C, order: 3000 },
		];
		// Drag C between A and B -> single write at 1500
		assert.deepEqual(planReorder(rows, C, 1), [{ id: C, order: 1500 }]);
		// Drag C to top (before A=1000) -> single write at 500
		assert.deepEqual(planReorder(rows, C, 0), [{ id: C, order: 500 }]);
		// Drag A to bottom (after C=3000) -> single write at 4000
		assert.deepEqual(planReorder(rows, A, 2), [{ id: A, order: 4000 }]);
	});

	it("inserts a newly created unordered session into an ordered list with a single write", () => {
		const rows: OrderEntry[] = [
			{ id: D, order: 0 },
			{ id: A, order: 1000 },
			{ id: B, order: 2000 },
		];
		assert.deepEqual(planReorder(rows, D, 1), [{ id: D, order: 1500 }]);
	});

	it("rebalances cleanly when float precision gap becomes too small or duplicate ranks exist", () => {
		const tight: OrderEntry[] = [
			{ id: A, order: 1000 },
			{ id: B, order: 1000 + 1e-7 },
			{ id: C, order: 2000 },
		];
		const writes = planReorder(tight, C, 1);
		assert.deepEqual(
			writes,
			[
				{ id: C, order: 2000 }, // wait: C already at 2000, so only changed rows are written!
				{ id: B, order: 3000 },
			].filter((w) => tight.find((r) => r.id === w.id)?.order !== w.order),
		);

		const dupes: OrderEntry[] = [
			{ id: A, order: 1000 },
			{ id: B, order: 1000 },
			{ id: C, order: 2000 },
		];
		assert.deepEqual(planReorder(dupes, C, 0), [
			{ id: C, order: 1000 },
			{ id: A, order: 2000 },
			{ id: B, order: 3000 },
		]);
	});

	it("returns no writes for no-op moves", () => {
		const rows: OrderEntry[] = [
			{ id: A, order: 1000 },
			{ id: B, order: 2000 },
		];
		assert.deepEqual(planReorder(rows, A, 0), []);
		assert.deepEqual(planReorder(rows, D, 0), []);
		assert.deepEqual(planReorder(rows, A, -1), []);
		assert.deepEqual(planReorder(rows, A, 2), []);
	});
});

describe("top-level rail ordering", () => {
	const items = [
		{ id: "devices", name: "Devices" },
		{ id: "kanban", name: "Kanban" },
		{ id: "coordinator", name: "Coordinator" },
		{ id: "crucible", name: "Crucible" },
	];

	it("returns original array identity when order is empty or references no items", () => {
		assert.equal(sortTopLevelItems(items, undefined), items);
		assert.equal(sortTopLevelItems(items, []), items);
		assert.equal(sortTopLevelItems(items, ["unknown-1", "unknown-2"]), items);
	});

	it("sorts listed items in saved order and appends unlisted new items in their original relative order", () => {
		const sorted = sortTopLevelItems(items, ["crucible", "devices", "crucible"]);
		assert.deepEqual(
			sorted.map((item) => item.id),
			["crucible", "devices", "kanban", "coordinator"],
		);
	});

	it("plans first reorder and interleaves content things with places", () => {
		const seq = ["devices", "kanban", "coordinator", "crucible"];
		assert.deepEqual(planTopLevelReorder(undefined, seq, seq, "coordinator", 0), [
			"coordinator",
			"devices",
			"kanban",
			"crucible",
		]);
		assert.deepEqual(planTopLevelReorder(undefined, seq, seq, "devices", 3), [
			"kanban",
			"coordinator",
			"crucible",
			"devices",
		]);
	});

	it("preserves hidden items and the root sessions anchor across reorders", () => {
		// Hidden content things stay anchored while visible places reorder.
		const saved = ["coordinator", "devices", "kanban", "crucible", "home"];
		const visible = ["coordinator", "crucible", "home"];
		assert.deepEqual(planTopLevelReorder(saved, visible, visible, "home", 1), [
			"coordinator",
			"devices",
			"kanban",
			"home",
			"crucible",
		]);

		// Root sessions anchor stays in place when interleaving content things and places.
		const seqWithSessions = ["devices", TOP_LEVEL_SESSIONS_SLOT, "crucible", "home"];
		const draggable = ["devices", "crucible", "home"];
		assert.deepEqual(planTopLevelReorder(undefined, seqWithSessions, draggable, "home", 1), [
			"devices",
			TOP_LEVEL_SESSIONS_SLOT,
			"home",
			"crucible",
		]);
		assert.deepEqual(planTopLevelReorder(undefined, seqWithSessions, draggable, "home", 0), [
			"home",
			"devices",
			TOP_LEVEL_SESSIONS_SLOT,
			"crucible",
		]);
	});

	it("caps stored order at MAX_TOP_LEVEL_ORDER while keeping visible items", () => {
		const stale = Array.from({ length: MAX_TOP_LEVEL_ORDER + 10 }, (_, i) => `stale-${i}`);
		const visible = ["a", "b"];
		const next = planTopLevelReorder(stale, visible, visible, "b", 0);
		assert.ok(next !== undefined);
		assert.equal(next.length, MAX_TOP_LEVEL_ORDER);
		assert.equal(next.includes("a"), true);
		assert.equal(next.includes("b"), true);
		assert.ok(next.indexOf("b") < next.indexOf("a"));
	});

	it("returns undefined for invalid or no-op top-level moves", () => {
		const seq = ["a", "b"];
		assert.equal(planTopLevelReorder(undefined, seq, seq, "a", 0), undefined);
		assert.equal(planTopLevelReorder(undefined, seq, seq, "missing", 0), undefined);
		assert.equal(planTopLevelReorder(undefined, seq, seq, "a", -1), undefined);
		assert.equal(planTopLevelReorder(undefined, seq, seq, "a", 2), undefined);
	});
});
