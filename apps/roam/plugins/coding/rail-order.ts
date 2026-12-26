// Pure session ordering and manual reorder planning for the coding rail:
// - Within each container (Global, project, or nested place), pinned sessions always sort above unpinned sessions.
// - Within each group (pinned with `PinnedOrder`, unpinned with `SessionOrder`), unordered present sessions have rank
//   `0` (the mark's fallback) and sort first, newest activity (`touchedAt`) first, so newly started or newly pinned
//   sessions land on top of their group.
// - Manually ordered present sessions have strictly positive ranks (`> 0`) and sort ascending, so background activity
//   never reshuffles them.
// - Inert sessions always sort last.
// - Reordering uses midpoint insertion when all other entries already have strictly increasing positive ranks and
//   enough precision gap remains (a single mark write); otherwise it cleanly rebalances the list to `STEP, 2*STEP, ...`.

import type { ChildRow, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { MAX_TOP_LEVEL_ORDER, Pinned, PinnedOrder, SessionOrder } from "./pins.ts";

/** Spacing between consecutive rebalanced ranks. */
export const ORDER_STEP = 1_000;

/** Anchor id preserving the root sessions block's position when root-level sessions coexist with reordered top-level items. */
export const TOP_LEVEL_SESSIONS_SLOT = "__sessions__";

/** Minimum gap between neighbouring ranks before a midpoint insert triggers a rebalance. */
const MIN_GAP = 1e-6;

/** A session row's id and its current order rank (`0`: unordered). */
export type OrderEntry = { readonly id: WorkspaceId; readonly order: number };

/** A mark write needed to persist a reorder. */
export type OrderWrite = { readonly id: WorkspaceId; readonly order: number };

/** Which side of a target row a dragged session will land on. */
export type DropEdge = "before" | "after";

/** Reads a positive finite order rank from `marks`, or `0` when absent or at its fallback. */
export function orderOf(marks: Readonly<Record<string, unknown>>, markName: string): number {
	const value = marks[markName];
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/** Compares two present sessions by `(order asc, touchedAt desc)`. */
export function compareSessionOrder(aOrder: number, aTouchedAt: number, bOrder: number, bTouchedAt: number): number {
	if (aOrder !== bOrder) return aOrder - bOrder;
	return bTouchedAt - aTouchedAt;
}

/**
 * The sessions among `children`: pinned present sessions first (`PinnedOrder asc, touchedAt desc`), then unpinned
 * present sessions (`SessionOrder asc, touchedAt desc`), with inert sessions always last.
 */
export function sortSessions(children: readonly ChildRow[]): ChildRow[] {
	return children.filter((child) => child.kind === SessionWorkspace.name).sort(compareChildSessions);
}

/** Comparator for session `ChildRow`s: pinned present first, then unpinned present, inert last. */
function compareChildSessions(a: ChildRow, b: ChildRow): number {
	if (a.presence.kind !== "present" && b.presence.kind !== "present") return 0;
	if (a.presence.kind !== "present") return 1;
	if (b.presence.kind !== "present") return -1;
	const aPinned = a.presence.marks[Pinned.name] === true;
	const bPinned = b.presence.marks[Pinned.name] === true;
	if (aPinned !== bPinned) return aPinned ? -1 : 1;
	const markName = aPinned ? PinnedOrder.name : SessionOrder.name;
	return compareSessionOrder(
		orderOf(a.presence.marks, markName),
		a.presence.touchedAt,
		orderOf(b.presence.marks, markName),
		b.presence.touchedAt,
	);
}

/**
 * Re-sorts already-constructed session rows when `pending` carries optimistic order overrides (`SessionOrder` or
 * `PinnedOrder`) for this group. Returns `rows` unchanged by identity when `pending` is empty or touches none of them.
 */
export function applyPendingOrder<
	T extends {
		readonly workspace: WorkspaceId;
		readonly presence:
			| { readonly kind: "inert" }
			| { readonly kind: "present"; readonly touchedAt: number; readonly marks: Readonly<Record<string, unknown>> };
	},
>(
	rows: readonly T[],
	pending: ReadonlyMap<WorkspaceId, number> | undefined,
	markName: string = SessionOrder.name,
): readonly T[] {
	if (pending === undefined || pending.size === 0 || rows.length < 2) return rows;
	if (!rows.some((row) => pending.has(row.workspace))) return rows;
	return [...rows].sort((a, b) => {
		if (a.presence.kind !== "present" && b.presence.kind !== "present") return 0;
		if (a.presence.kind !== "present") return 1;
		if (b.presence.kind !== "present") return -1;
		const aOrder = pending.get(a.workspace) ?? orderOf(a.presence.marks, markName);
		const bOrder = pending.get(b.workspace) ?? orderOf(b.presence.marks, markName);
		return compareSessionOrder(aOrder, a.presence.touchedAt, bOrder, b.presence.touchedAt);
	});
}

/**
 * Computes the destination index in the resulting array when dropping `draggedId` on `edge` of `targetId` within `ids`.
 * Returns `undefined` when the drop is invalid or would leave the order unchanged.
 */
export function dropTargetIndex<T extends string>(
	ids: readonly T[],
	draggedId: T,
	targetId: T,
	edge: DropEdge,
): number | undefined {
	const from = ids.indexOf(draggedId);
	const target = ids.indexOf(targetId);
	if (from === -1 || target === -1 || from === target) return undefined;
	const slot = edge === "before" ? target : target + 1;
	const to = slot > from ? slot - 1 : slot;
	return to === from ? undefined : to;
}

/**
 * Sorts top-level rail items according to a saved ordered list of ids (`order`).
 * Items present in `order` appear first in that exact order; items not listed (e.g. newly created projects or content
 * things) follow in their original relative order. Returns `items` unchanged by identity when `order` is empty or
 * references none of them.
 */
export function sortTopLevelItems<T extends { readonly id: string }>(
	items: readonly T[],
	order: readonly string[] | undefined,
): readonly T[] {
	if (order === undefined || order.length === 0 || items.length < 2) return items;
	const rank = new Map<string, number>();
	for (let i = 0; i < order.length; i++) {
		const id = order[i]!;
		if (!rank.has(id)) rank.set(id, i);
	}
	if (!items.some((item) => rank.has(item.id))) return items;
	return items
		.map((item, idx) => ({ item, idx, order: rank.get(item.id) }))
		.sort((a, b) => {
			if (a.order !== undefined && b.order !== undefined) return a.order - b.order;
			if (a.order !== undefined) return -1;
			if (b.order !== undefined) return 1;
			return a.idx - b.idx;
		})
		.map(({ item }) => item);
}

/**
 * Plans the updated persisted id list when moving `movedId` to `targetIndex` within `draggableIds`.
 * Preserves any non-visible ids from `savedOrder` (such as content things hidden while `thingsShown === "none"` or
 * the root sessions anchor) in their relative positions, while capping the stored list at `MAX_TOP_LEVEL_ORDER`.
 * Returns `undefined` when the move is invalid or a no-op.
 */
export function planTopLevelReorder(
	savedOrder: readonly string[] | undefined,
	currentSequence: readonly string[],
	draggableIds: readonly string[],
	movedId: string,
	targetIndex: number,
): readonly string[] | undefined {
	const from = draggableIds.indexOf(movedId);
	if (from === -1 || targetIndex < 0 || targetIndex >= draggableIds.length || from === targetIndex) return undefined;
	const nextDraggable = [...draggableIds];
	nextDraggable.splice(from, 1);
	nextDraggable.splice(targetIndex, 0, movedId);

	const merged: string[] = [];
	const seen = new Set<string>();
	for (const id of savedOrder ?? []) {
		if (!seen.has(id)) {
			seen.add(id);
			merged.push(id);
		}
	}
	for (const id of currentSequence) {
		if (!seen.has(id)) {
			seen.add(id);
			merged.push(id);
		}
	}

	const oldPos = merged.indexOf(movedId);
	if (oldPos !== -1) merged.splice(oldPos, 1);
	const nextNeighbor = nextDraggable[targetIndex + 1];
	const prevNeighbor = nextDraggable[targetIndex - 1];
	const nextPos = nextNeighbor === undefined ? -1 : merged.indexOf(nextNeighbor);
	if (nextPos !== -1) {
		merged.splice(nextPos, 0, movedId);
	} else {
		const prevPos = prevNeighbor === undefined ? -1 : merged.indexOf(prevNeighbor);
		if (prevPos !== -1) merged.splice(prevPos + 1, 0, movedId);
		else merged.push(movedId);
	}

	if (merged.length <= MAX_TOP_LEVEL_ORDER) return merged;
	const visible = new Set(currentSequence);
	const trimmed: string[] = [];
	let excess = merged.length - MAX_TOP_LEVEL_ORDER;
	for (const id of merged) {
		if (excess > 0 && !visible.has(id)) {
			excess--;
			continue;
		}
		trimmed.push(id);
	}
	return trimmed.slice(0, MAX_TOP_LEVEL_ORDER);
}

/**
 * Plans the minimal positive order mark writes to move `movedId` to `targetIndex` within `rows`.
 * After applying the returned writes, every row in the resulting list has a strictly increasing positive rank, so
 * activity changes never reshuffle the list while future newly created sessions (rank `0`) still land on top.
 */
export function planReorder(
	rows: readonly OrderEntry[],
	movedId: WorkspaceId,
	targetIndex: number,
): readonly OrderWrite[] {
	const from = rows.findIndex((row) => row.id === movedId);
	if (from === -1 || targetIndex < 0 || targetIndex >= rows.length || from === targetIndex) return [];
	const next = [...rows];
	const [moved] = next.splice(from, 1);
	next.splice(targetIndex, 0, moved!);

	if (othersStrictlyOrdered(next, targetIndex)) {
		const before = targetIndex > 0 ? next[targetIndex - 1]!.order : 0;
		const after = targetIndex + 1 < next.length ? next[targetIndex + 1]!.order : undefined;
		const candidate = after === undefined ? before + ORDER_STEP : (before + after) / 2;
		const gapOk = after === undefined ? Number.isFinite(candidate) : after - before > MIN_GAP;
		if (gapOk && candidate > before && (after === undefined || candidate < after)) {
			return moved!.order === candidate ? [] : [{ id: movedId, order: candidate }];
		}
	}

	const writes: OrderWrite[] = [];
	for (let i = 0; i < next.length; i++) {
		const entry = next[i]!;
		const rank = (i + 1) * ORDER_STEP;
		if (entry.order !== rank) writes.push({ id: entry.id, order: rank });
	}
	return writes;
}

/** Whether every entry in `rows` other than `skipIndex` already has a strictly increasing positive rank. */
function othersStrictlyOrdered(rows: readonly OrderEntry[], skipIndex: number): boolean {
	let prev = 0;
	for (let i = 0; i < rows.length; i++) {
		if (i === skipIndex) continue;
		const order = rows[i]!.order;
		if (!(order > prev)) return false;
		prev = order;
	}
	return true;
}
