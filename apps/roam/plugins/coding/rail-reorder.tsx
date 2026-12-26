// Manual drag-and-drop and menu reordering in the coding rail:
// - Sessions within each container's pinned and unpinned groups (persisted lazily through `MyMarks` via `PinnedOrder`
//   and `SessionOrder`).
// - Top-level rail items (root content things and places, persisted lazily through `MyPreferences` via `TopLevelOrder`).
// Dragging keeps each row's mention/URL payload intact so dropping onto a composer still inserts a mention chip, while
// dropping onto a sibling in the same scope reorders it with instant optimistic updates and per-row subscriptions.

import { MyMarks, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import { namedContext, useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import {
	createContext,
	type DragEvent,
	type ReactNode,
	type RefObject,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { PinnedOrder, SessionOrder, type StoredTopLevelOrder, TopLevelOrder } from "./pins.ts";
import { codingPlugin } from "./plugin.ts";
import type { ReorderCalls } from "./rail-model.ts";
import {
	type DropEdge,
	dropTargetIndex,
	type OrderEntry,
	type OrderWrite,
	planReorder,
	planTopLevelReorder,
} from "./rail-order.ts";

/** Identifies a reorderable group in the rail: a level's pinned/unpinned sessions or the root's top-level items. */
export type ReorderScope = `pinned:${WorkspaceId}` | `level:${WorkspaceId}` | `top:${WorkspaceId}`;

/** Level `workspace`'s pinned session reorder scope. */
export function pinnedLevelScope(workspace: WorkspaceId): ReorderScope {
	return `pinned:${workspace}`;
}

/** Level `workspace`'s unpinned session reorder scope. */
export function levelScope(workspace: WorkspaceId): ReorderScope {
	return `level:${workspace}`;
}

/** Root `workspace`'s top-level item reorder scope (content things and places). */
export function topLevelScope(workspace: WorkspaceId): ReorderScope {
	return `top:${workspace}`;
}

/** Snapshot of a root level's top-level items used at drag/menu time to plan a reorder. */
export type TopLevelReorderState = {
	readonly savedOrder: readonly string[] | undefined;
	readonly currentSequence: readonly string[];
	readonly draggableIds: readonly string[];
};

/** Drag state of a single row within its scope. */
export type RowDragState = "dragging" | DropEdge | undefined;

/** Custom MIME type identifying an in-rail session reorder drag alongside the row's mention data. */
const SESSION_DRAG_TYPE = "application/x-pi-coding-session";

/** Custom MIME type identifying an in-rail top-level item reorder drag alongside the row's mention data. */
const TOP_LEVEL_DRAG_TYPE = "application/x-pi-coding-top-level";

/** Fallback clear timeout after a write batch resolves, in case a row leaves or stand-ins don't push live state. */
const SETTLE_CLEAR_MS = 1_500;

/** Only the setter is needed while writing marks. */
const NO_READ = [] as const;

/** Current value read before merging a root's updated top-level order into `MyPreferences`. */
const PREF_CURRENT = ["current"] as const;

type PendingScope = {
	readonly generation: number;
	readonly mark: string;
	readonly values: ReadonlyMap<WorkspaceId, number>;
	settled: boolean;
	timer: ReturnType<typeof setTimeout> | undefined;
};

type ReorderJob = {
	readonly scope: ReorderScope;
	readonly generation: number;
	readonly mark: string;
	readonly writes: readonly OrderWrite[];
};

type PendingTopLevel = {
	readonly generation: number;
	readonly order: readonly string[];
	settled: boolean;
	timer: ReturnType<typeof setTimeout> | undefined;
};

type TopLevelJob = {
	readonly root: WorkspaceId;
	readonly generation: number;
	readonly order: readonly string[];
};

/**
 * Per-rail store for drag indicators, optimistic order overrides, and queued persistence writes.
 * Subscribers are scoped per list (pending order) and per row (drag/drop indicator), so dragging or dropping in one
 * level never re-renders other levels or unaffected rows.
 */
export class RailReorderStore {
	readonly #pending = new Map<ReorderScope, PendingScope>();
	readonly #pendingTop = new Map<WorkspaceId, PendingTopLevel>();
	readonly #scopeListeners = new Map<ReorderScope, Set<() => void>>();
	readonly #rowListeners = new Map<string, Set<() => void>>();
	readonly #queueListeners = new Set<() => void>();
	readonly #topQueueListeners = new Set<() => void>();
	readonly #queue: ReorderJob[] = [];
	readonly #topQueue: TopLevelJob[] = [];
	#generation = 0;
	#drag: { readonly scope: ReorderScope; readonly item: string } | undefined;
	#indicator: { readonly scope: ReorderScope; readonly target: string; readonly edge: DropEdge } | undefined;

	readonly subscribeScope = (scope: ReorderScope, listener: () => void): (() => void) => {
		let set = this.#scopeListeners.get(scope);
		if (set === undefined) {
			set = new Set();
			this.#scopeListeners.set(scope, set);
		}
		set.add(listener);
		return () => {
			set.delete(listener);
			if (set.size === 0) this.#scopeListeners.delete(scope);
		};
	};

	readonly pendingOf = (scope: ReorderScope): ReadonlyMap<WorkspaceId, number> | undefined =>
		this.#pending.get(scope)?.values;

	readonly pendingTopOf = (root: WorkspaceId): readonly string[] | undefined => this.#pendingTop.get(root)?.order;

	readonly subscribeRow = (scope: ReorderScope, item: string, listener: () => void): (() => void) => {
		const key = rowKey(scope, item);
		let set = this.#rowListeners.get(key);
		if (set === undefined) {
			set = new Set();
			this.#rowListeners.set(key, set);
		}
		set.add(listener);
		return () => {
			set.delete(listener);
			if (set.size === 0) this.#rowListeners.delete(key);
		};
	};

	readonly rowState = (scope: ReorderScope, item: string): RowDragState => {
		if (this.#drag?.scope === scope && this.#drag.item === item) return "dragging";
		if (this.#indicator?.scope === scope && this.#indicator.target === item) return this.#indicator.edge;
		return undefined;
	};

	readonly subscribeQueue = (listener: () => void): (() => void) => {
		this.#queueListeners.add(listener);
		return () => this.#queueListeners.delete(listener);
	};

	readonly hasWork = (): boolean => this.#queue.length > 0;

	readonly subscribeTopQueue = (listener: () => void): (() => void) => {
		this.#topQueueListeners.add(listener);
		return () => this.#topQueueListeners.delete(listener);
	};

	readonly hasTopWork = (): boolean => this.#topQueue.length > 0;

	/** Whether an item from `scope` is currently being dragged. */
	isDraggingScope(scope: ReorderScope): boolean {
		return this.#drag?.scope === scope;
	}

	/** Starts dragging `item` within `scope`. */
	startDrag(scope: ReorderScope, item: string): void {
		const prevDrag = this.#drag;
		const prevInd = this.#indicator;
		this.#drag = { scope, item };
		this.#indicator = undefined;
		if (prevDrag !== undefined) this.#notifyRow(prevDrag.scope, prevDrag.item);
		if (prevInd !== undefined) this.#notifyRow(prevInd.scope, prevInd.target);
		this.#notifyRow(scope, item);
	}

	/** Updates the drop indicator while hovering `target`'s `edge` within `scope`. */
	overRow(scope: ReorderScope, target: string, edge: DropEdge, ids: readonly string[]): boolean {
		if (this.#drag?.scope !== scope) return false;
		const valid = dropTargetIndex(ids, this.#drag.item, target, edge) !== undefined;
		const next = valid ? { scope, target, edge } : undefined;
		if (
			this.#indicator?.scope === next?.scope &&
			this.#indicator?.target === next?.target &&
			this.#indicator?.edge === next?.edge
		) {
			return true;
		}
		const prev = this.#indicator;
		this.#indicator = next;
		if (prev !== undefined) this.#notifyRow(prev.scope, prev.target);
		if (next !== undefined) this.#notifyRow(next.scope, next.target);
		return true;
	}

	/** Clears the drop indicator when leaving `scope`. */
	leaveScope(scope: ReorderScope): void {
		if (this.#indicator?.scope !== scope) return;
		const prev = this.#indicator;
		this.#indicator = undefined;
		this.#notifyRow(prev.scope, prev.target);
	}

	/** Ends any active drag and clears its indicator. */
	endDrag(): void {
		const prevDrag = this.#drag;
		const prevInd = this.#indicator;
		this.#drag = undefined;
		this.#indicator = undefined;
		if (prevDrag !== undefined) this.#notifyRow(prevDrag.scope, prevDrag.item);
		if (prevInd !== undefined) this.#notifyRow(prevInd.scope, prevInd.target);
	}

	/** Drops the dragged session onto `target`'s `edge` within `scope` and persists the resulting order. */
	dropOn(scope: ReorderScope, entries: readonly OrderEntry[], target: WorkspaceId, edge: DropEdge): void {
		const dragged = this.#drag?.scope === scope ? (this.#drag.item as WorkspaceId) : undefined;
		this.endDrag();
		if (dragged === undefined) return;
		const to = dropTargetIndex(
			entries.map((entry) => entry.id),
			dragged,
			target,
			edge,
		);
		if (to !== undefined) this.reorder(scope, entries, dragged, to);
	}

	/** Drops the dragged top-level item onto `target`'s `edge` within `root` and persists the resulting order. */
	dropTopLevel(root: WorkspaceId, state: TopLevelReorderState, target: string, edge: DropEdge): void {
		const scope = topLevelScope(root);
		const dragged = this.#drag?.scope === scope ? this.#drag.item : undefined;
		this.endDrag();
		if (dragged === undefined) return;
		const to = dropTargetIndex(state.draggableIds, dragged, target, edge);
		if (to !== undefined) this.reorderTopLevel(root, state, dragged, to);
	}

	/** Moves `movedId` to `targetIndex` within `scope`, updating optimistically and queuing `MyMarks` writes. */
	reorder(scope: ReorderScope, entries: readonly OrderEntry[], movedId: WorkspaceId, targetIndex: number): void {
		const writes = planReorder(entries, movedId, targetIndex);
		if (writes.length === 0) return;
		const mark = scope.startsWith("pinned:") ? PinnedOrder.name : SessionOrder.name;
		const prev = this.#pending.get(scope);
		if (prev?.timer !== undefined) clearTimeout(prev.timer);
		const generation = ++this.#generation;
		const values = new Map(prev?.values);
		for (const write of writes) values.set(write.id, write.order);
		this.#pending.set(scope, { generation, mark, values, settled: false, timer: undefined });
		this.#notifyScope(scope);

		// Coalesce any not-yet-started queued job for the same scope so rapid drags converge directly.
		const queuedIndex = this.#queue.findIndex((job) => job.scope === scope);
		if (queuedIndex !== -1) {
			const existing = this.#queue[queuedIndex]!;
			const merged = new Map<WorkspaceId, number>();
			for (const w of existing.writes) merged.set(w.id, w.order);
			for (const w of writes) merged.set(w.id, w.order);
			this.#queue[queuedIndex] = {
				scope,
				generation,
				mark,
				writes: [...merged.entries()].map(([id, order]) => ({ id, order })),
			};
		} else {
			this.#queue.push({ scope, generation, mark, writes });
		}
		this.#notifyQueue();
	}

	/** Moves top-level item `movedId` to `targetIndex` within `root`, updating optimistically and queuing a preference write. */
	reorderTopLevel(root: WorkspaceId, state: TopLevelReorderState, movedId: string, targetIndex: number): void {
		const order = planTopLevelReorder(
			state.savedOrder,
			state.currentSequence,
			state.draggableIds,
			movedId,
			targetIndex,
		);
		if (order === undefined) return;
		const prev = this.#pendingTop.get(root);
		if (prev?.timer !== undefined) clearTimeout(prev.timer);
		const generation = ++this.#generation;
		this.#pendingTop.set(root, { generation, order, settled: false, timer: undefined });
		this.#notifyScope(topLevelScope(root));

		const queuedIndex = this.#topQueue.findIndex((job) => job.root === root);
		if (queuedIndex !== -1) this.#topQueue[queuedIndex] = { root, generation, order };
		else this.#topQueue.push({ root, generation, order });
		this.#notifyTopQueue();
	}

	/** Pops the next mark write job, or `undefined` when idle. */
	shiftJob(): ReorderJob | undefined {
		const job = this.#queue.shift();
		if (job !== undefined) this.#notifyQueue();
		return job;
	}

	/** Pops the next top-level preference write job, or `undefined` when idle. */
	shiftTopJob(): TopLevelJob | undefined {
		const job = this.#topQueue.shift();
		if (job !== undefined) this.#notifyTopQueue();
		return job;
	}

	/** Marks a write batch settled; clears its optimistic overlay once live marks catch up (or after a fallback delay). */
	markSettled(scope: ReorderScope, generation: number): void {
		const current = this.#pending.get(scope);
		if (current === undefined || current.generation !== generation) return;
		current.settled = true;
		current.timer = setTimeout(() => {
			const latest = this.#pending.get(scope);
			if (latest === undefined || latest.generation !== generation) return;
			this.#pending.delete(scope);
			this.#notifyScope(scope);
		}, SETTLE_CLEAR_MS);
	}

	/** Marks a top-level order write settled; clears its optimistic overlay once the live preference catches up. */
	markTopSettled(root: WorkspaceId, generation: number): void {
		const current = this.#pendingTop.get(root);
		if (current === undefined || current.generation !== generation) return;
		current.settled = true;
		current.timer = setTimeout(() => {
			const latest = this.#pendingTop.get(root);
			if (latest === undefined || latest.generation !== generation) return;
			this.#pendingTop.delete(root);
			this.#notifyScope(topLevelScope(root));
		}, SETTLE_CLEAR_MS);
	}

	/** Rolls back an optimistic overlay when its write fails or `MyMarks` is unavailable. */
	markFailed(scope: ReorderScope, generation: number): void {
		const current = this.#pending.get(scope);
		if (current === undefined || current.generation !== generation) return;
		if (current.timer !== undefined) clearTimeout(current.timer);
		this.#pending.delete(scope);
		this.#notifyScope(scope);
	}

	/** Rolls back an optimistic top-level overlay when its write fails or `MyPreferences` is unavailable. */
	markTopFailed(root: WorkspaceId, generation: number): void {
		const current = this.#pendingTop.get(root);
		if (current === undefined || current.generation !== generation) return;
		if (current.timer !== undefined) clearTimeout(current.timer);
		this.#pendingTop.delete(root);
		this.#notifyScope(topLevelScope(root));
	}

	/** Clears every queued mark job as failed (used when `MyMarks` itself cannot be held). */
	failAll(): void {
		while (this.#queue.length > 0) {
			const job = this.#queue.shift()!;
			this.markFailed(job.scope, job.generation);
		}
		this.#notifyQueue();
	}

	/** Clears every queued top-level job as failed (used when `MyPreferences` itself cannot be held). */
	failAllTop(): void {
		while (this.#topQueue.length > 0) {
			const job = this.#topQueue.shift()!;
			this.markTopFailed(job.root, job.generation);
		}
		this.#notifyTopQueue();
	}

	/** Clears an optimistic overlay as soon as the live rows reflect every written rank. */
	reconcile(scope: ReorderScope, liveRows: readonly OrderEntry[]): void {
		const current = this.#pending.get(scope);
		if (current === undefined) return;
		const byId = new Map(liveRows.map((row) => [row.id, row.order]));
		for (const [id, expected] of current.values) {
			const live = byId.get(id);
			if (live !== undefined && live !== expected) return;
		}
		if (current.timer !== undefined) clearTimeout(current.timer);
		this.#pending.delete(scope);
		this.#notifyScope(scope);
	}

	/** Clears a top-level optimistic overlay as soon as the live preference reflects the written order. */
	reconcileTopLevel(root: WorkspaceId, liveOrder: readonly string[] | undefined): void {
		const current = this.#pendingTop.get(root);
		if (current === undefined || liveOrder === undefined) return;
		if (liveOrder.length !== current.order.length || liveOrder.some((id, idx) => id !== current.order[idx])) {
			return;
		}
		if (current.timer !== undefined) clearTimeout(current.timer);
		this.#pendingTop.delete(root);
		this.#notifyScope(topLevelScope(root));
	}

	/** Clears all timers on unmount. */
	dispose(): void {
		for (const entry of this.#pending.values()) {
			if (entry.timer !== undefined) clearTimeout(entry.timer);
		}
		for (const entry of this.#pendingTop.values()) {
			if (entry.timer !== undefined) clearTimeout(entry.timer);
		}
		this.#pending.clear();
		this.#pendingTop.clear();
		this.#queue.length = 0;
		this.#topQueue.length = 0;
	}

	#notifyScope(scope: ReorderScope): void {
		const listeners = this.#scopeListeners.get(scope);
		if (listeners === undefined) return;
		for (const listener of listeners) listener();
	}

	#notifyRow(scope: ReorderScope, item: string): void {
		const listeners = this.#rowListeners.get(rowKey(scope, item));
		if (listeners === undefined) return;
		for (const listener of listeners) listener();
	}

	#notifyQueue(): void {
		for (const listener of this.#queueListeners) listener();
	}

	#notifyTopQueue(): void {
		for (const listener of this.#topQueueListeners) listener();
	}
}

function rowKey(scope: ReorderScope, item: string): string {
	return `${scope}\0${item}`;
}

const ReorderStoreContext = namedContext<RailReorderStore | undefined>(
	codingPlugin.id("rail-reorder-store"),
	undefined,
);

/** Provides the rail's reorder store and lazily writes queued order marks and preferences. */
export function RailReorderProvider({ children }: { readonly children: ReactNode }) {
	const [store] = useState(() => new RailReorderStore());
	useEffect(() => () => store.dispose(), [store]);
	return (
		<ReorderStoreContext value={store}>
			<ReorderWriter store={store} />
			<TopLevelOrderWriter store={store} />
			{children}
		</ReorderStoreContext>
	);
}

/** Acquires `MyMarks` only while session reorder writes are queued and flushes each batch in order. */
function ReorderWriter({ store }: { readonly store: RailReorderStore }) {
	const [writing, setWriting] = useState(false);
	const hasQueued = useSyncExternalStore(store.subscribeQueue, store.hasWork);
	const active = hasQueued || writing;
	const hold = useHeld(MyMarks, active ? {} : undefined, NO_READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const { overlap } = useAction(held);
	const busy = useRef(false);

	useEffect(() => {
		if (!hasQueued || writing || busy.current) return;
		if (hold.kind === "failed" || hold.kind === "unavailable") {
			store.failAll();
			return;
		}
		if (held === undefined) return;
		const job = store.shiftJob();
		if (job === undefined) return;
		busy.current = true;
		setWriting(true);
		void overlap(async (ctx) => {
			await Promise.all(
				job.writes.map((write) =>
					held.plain.set({ workspace: write.id, row: write.id, mark: job.mark, value: write.order }, ctx),
				),
			);
		}).then((reply) => {
			busy.current = false;
			if (reply.kind === "done") store.markSettled(job.scope, job.generation);
			else store.markFailed(job.scope, job.generation);
			setWriting(false);
		});
	}, [hasQueued, writing, hold.kind, held, overlap, store]);

	return null;
}

/** Acquires `MyPreferences` only while top-level reorder writes are queued and persists each order update. */
function TopLevelOrderWriter({ store }: { readonly store: RailReorderStore }) {
	const [writing, setWriting] = useState(false);
	const hasQueued = useSyncExternalStore(store.subscribeTopQueue, store.hasTopWork);
	const active = hasQueued || writing;
	const hold = useHeld(MyPreferences, active ? { key: TopLevelOrder.name } : undefined, PREF_CURRENT);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const { overlap } = useAction(held);
	const busy = useRef(false);

	useEffect(() => {
		if (!hasQueued || writing || busy.current) return;
		if (hold.kind === "failed" || hold.kind === "unavailable") {
			store.failAllTop();
			return;
		}
		if (held === undefined) return;
		const job = store.shiftTopJob();
		if (job === undefined) return;
		busy.current = true;
		setWriting(true);
		const existing = readPreferenceValue(TopLevelOrder, held.data.current);
		const next: StoredTopLevelOrder = { ...existing, [job.root]: [...job.order] };
		void overlap(async (ctx) => {
			await held.plain.set({ version: TopLevelOrder.version, value: next }, ctx);
		}).then((reply) => {
			busy.current = false;
			if (reply.kind === "done") store.markTopSettled(job.root, job.generation);
			else store.markTopFailed(job.root, job.generation);
			setWriting(false);
		});
	}, [hasQueued, writing, hold.kind, held, overlap, store]);

	return null;
}

/** Returns the rail's reorder store, or `undefined` outside the coding rail. */
export function useReorderStore(): RailReorderStore | undefined {
	return useContext(ReorderStoreContext);
}

const NOOP_SUBSCRIBE = () => () => {};
const NO_PENDING = () => undefined;

/** The optimistic order map for `scope`, or `undefined` when no reorder is pending there. */
export function usePendingOrder(scope: ReorderScope): ReadonlyMap<WorkspaceId, number> | undefined {
	const store = useReorderStore();
	const subscribe = useCallback(
		(listener: () => void) => (store === undefined ? () => {} : store.subscribeScope(scope, listener)),
		[store, scope],
	);
	const get = useCallback(() => store?.pendingOf(scope), [store, scope]);
	return useSyncExternalStore(
		store === undefined ? NOOP_SUBSCRIBE : subscribe,
		store === undefined ? NO_PENDING : get,
	);
}

/** The optimistic top-level item order for `root`, or `undefined` when no top-level reorder is pending. */
export function usePendingTopLevelOrder(root: WorkspaceId): readonly string[] | undefined {
	const store = useReorderStore();
	const scope = topLevelScope(root);
	const subscribe = useCallback(
		(listener: () => void) => (store === undefined ? () => {} : store.subscribeScope(scope, listener)),
		[store, scope],
	);
	const get = useCallback(() => store?.pendingTopOf(root), [store, root]);
	return useSyncExternalStore(
		store === undefined ? NOOP_SUBSCRIBE : subscribe,
		store === undefined ? NO_PENDING : get,
	);
}

/** Clears `scope`'s settled optimistic overlay once `liveRows` reflect the written server marks. */
export function useReconcileOrder(scope: ReorderScope, liveRows: readonly OrderEntry[]): void {
	const store = useReorderStore();
	useEffect(() => {
		store?.reconcile(scope, liveRows);
	}, [store, scope, liveRows]);
}

/** Clears `root`'s settled optimistic top-level overlay once the live preference matches it. */
export function useReconcileTopLevelOrder(root: WorkspaceId, liveOrder: readonly string[] | undefined): void {
	const store = useReorderStore();
	useEffect(() => {
		store?.reconcileTopLevel(root, liveOrder);
	}, [store, root, liveOrder]);
}

/** This row's drag/drop visual state (`"dragging" | "before" | "after" | undefined`). */
export function useRowDragState(scope: ReorderScope, item: string, enabled: boolean): RowDragState {
	const store = useReorderStore();
	const subscribe = useCallback(
		(listener: () => void) =>
			store === undefined || !enabled ? () => {} : store.subscribeRow(scope, item, listener),
		[store, scope, item, enabled],
	);
	const get = useCallback(
		() => (store === undefined || !enabled ? undefined : store.rowState(scope, item)),
		[store, scope, item, enabled],
	);
	return useSyncExternalStore(
		store === undefined || !enabled ? NOOP_SUBSCRIBE : subscribe,
		store === undefined || !enabled ? NO_PENDING : get,
	);
}

/** Computes whether `event.clientY` falls in the top or bottom half of the row's own line element. */
function edgeOf(event: DragEvent<HTMLElement>): DropEdge {
	const marker = event.currentTarget.querySelector<HTMLElement>(
		"[data-coding-row], [data-coding-thing], [data-coding-inert]",
	);
	const line =
		marker === null
			? event.currentTarget
			: marker.hasAttribute("data-coding-inert")
				? marker
				: (marker.parentElement ?? event.currentTarget);
	const rect = line.getBoundingClientRect();
	return event.clientY < rect.top + rect.height / 2 ? "before" : "after";
}

type DragHandlers = {
	readonly onDragStart?: (event: DragEvent<HTMLElement>) => void;
	readonly onDragOver?: (event: DragEvent<HTMLElement>) => void;
	readonly onDrop?: (event: DragEvent<HTMLElement>) => void;
	readonly onDragEnd?: () => void;
};

/** Event handlers that make a session `<SideNavigation.Item>` drag-to-reorderable within `scope`. */
export function useSessionDragHandlers(
	scope: ReorderScope,
	session: WorkspaceId,
	entriesRef: RefObject<readonly OrderEntry[]>,
	enabled: boolean,
): DragHandlers {
	const store = useReorderStore();
	return useMemo(() => {
		if (store === undefined || !enabled) return {};
		const isOwnItem = (event: DragEvent<HTMLElement>): boolean =>
			(event.target as Element | null)?.closest("[data-coding-item]") === event.currentTarget;
		return {
			onDragStart: (event: DragEvent<HTMLElement>) => {
				if (!isOwnItem(event)) return;
				if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
				store.startDrag(scope, session);
				event.dataTransfer.setData(SESSION_DRAG_TYPE, session);
				event.dataTransfer.effectAllowed = "copyMove";
			},
			onDragOver: (event: DragEvent<HTMLElement>) => {
				if (!store.isDraggingScope(scope)) return;
				event.preventDefault();
				event.stopPropagation();
				event.dataTransfer.dropEffect = "move";
				store.overRow(
					scope,
					session,
					edgeOf(event),
					entriesRef.current.map((entry) => entry.id),
				);
			},
			onDrop: (event: DragEvent<HTMLElement>) => {
				if (!store.isDraggingScope(scope)) return;
				event.preventDefault();
				event.stopPropagation();
				store.dropOn(scope, entriesRef.current, session, edgeOf(event));
			},
			onDragEnd: () => {
				store.endDrag();
			},
		};
	}, [store, scope, session, entriesRef, enabled]);
}

/** Event handlers that make a top-level `<SideNavigation.Item>` drag-to-reorderable within `root`. */
export function useTopLevelDragHandlers(
	root: WorkspaceId,
	itemId: string,
	stateRef: RefObject<TopLevelReorderState>,
	enabled: boolean,
): DragHandlers {
	const store = useReorderStore();
	const scope = topLevelScope(root);
	return useMemo(() => {
		if (store === undefined || !enabled) return {};
		const isOwnItem = (event: DragEvent<HTMLElement>): boolean =>
			(event.target as Element | null)?.closest("[data-coding-item]") === event.currentTarget;
		return {
			onDragStart: (event: DragEvent<HTMLElement>) => {
				if (!isOwnItem(event)) return;
				if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
				store.startDrag(scope, itemId);
				event.dataTransfer.setData(TOP_LEVEL_DRAG_TYPE, itemId);
				event.dataTransfer.effectAllowed = "copyMove";
			},
			onDragOver: (event: DragEvent<HTMLElement>) => {
				if (!store.isDraggingScope(scope)) return;
				event.preventDefault();
				event.stopPropagation();
				event.dataTransfer.dropEffect = "move";
				store.overRow(scope, itemId, edgeOf(event), stateRef.current.draggableIds);
			},
			onDrop: (event: DragEvent<HTMLElement>) => {
				if (!store.isDraggingScope(scope)) return;
				event.preventDefault();
				event.stopPropagation();
				store.dropTopLevel(root, stateRef.current, itemId, edgeOf(event));
			},
			onDragEnd: () => {
				store.endDrag();
			},
		};
	}, [store, root, scope, itemId, stateRef, enabled]);
}

/** Menu reorder callbacks (`Move up` / `Move down`) supplied to the built-in row menu by its surrounding list. */
const SessionMoveContext = createContext<ReorderCalls | undefined>(undefined);

/** Provides `Move up` / `Move down` callbacks for one reorderable row's menu. */
export const SessionMoveProvider = SessionMoveContext.Provider;

/** Reads `Move up` / `Move down` callbacks for the current row, if it sits in a reorderable list. */
export function useSessionMove(): ReorderCalls | undefined {
	return useContext(SessionMoveContext);
}

/** Builds `Move up` / `Move down` callbacks for `session` using `entriesRef` at click time (keeps row memoized). */
export function useSessionMoveCalls(
	scope: ReorderScope,
	session: WorkspaceId,
	entriesRef: RefObject<readonly OrderEntry[]>,
	canMoveUp: boolean,
	canMoveDown: boolean,
): ReorderCalls | undefined {
	const store = useReorderStore();
	return useMemo(() => {
		if (store === undefined || (!canMoveUp && !canMoveDown)) return undefined;
		const moveBy = (delta: -1 | 1) => () => {
			const entries = entriesRef.current;
			const index = entries.findIndex((entry) => entry.id === session);
			if (index === -1) return;
			const target = index + delta;
			if (target >= 0 && target < entries.length) store.reorder(scope, entries, session, target);
		};
		return {
			...(canMoveUp ? { moveUp: moveBy(-1) } : undefined),
			...(canMoveDown ? { moveDown: moveBy(1) } : undefined),
		};
	}, [store, scope, session, entriesRef, canMoveUp, canMoveDown]);
}

/** Builds `Move up` / `Move down` callbacks for top-level item `itemId` using `stateRef` at click time. */
export function useTopLevelMoveCalls(
	root: WorkspaceId,
	itemId: string,
	stateRef: RefObject<TopLevelReorderState>,
	canMoveUp: boolean,
	canMoveDown: boolean,
): ReorderCalls | undefined {
	const store = useReorderStore();
	return useMemo(() => {
		if (store === undefined || (!canMoveUp && !canMoveDown)) return undefined;
		const moveBy = (delta: -1 | 1) => () => {
			const state = stateRef.current;
			const index = state.draggableIds.indexOf(itemId);
			if (index === -1) return;
			const target = index + delta;
			if (target >= 0 && target < state.draggableIds.length) {
				store.reorderTopLevel(root, state, itemId, target);
			}
		};
		return {
			...(canMoveUp ? { moveUp: moveBy(-1) } : undefined),
			...(canMoveDown ? { moveDown: moveBy(1) } : undefined),
		};
	}, [store, root, itemId, stateRef, canMoveUp, canMoveDown]);
}
