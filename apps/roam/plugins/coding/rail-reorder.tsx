// Manual drag-and-drop and menu reordering for sessions in the coding rail (each container's pinned sessions and
// unpinned sessions independently). Dragging keeps the row's mention/URL payload intact so dropping onto a composer
// still inserts a mention chip, while dropping onto a sibling session in the same group reorders it. Marks are written
// lazily through `MyMarks` only when a reorder runs (no hold opened at rest), with per-scope optimistic ordering so
// the dropped row moves without waiting for a server round-trip or re-rendering other levels.

import { MyMarks, type WorkspaceId } from "@earendil-works/pi-roam/v1";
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
import { PinnedOrder, SessionOrder } from "./pins.ts";
import { codingPlugin } from "./plugin.ts";
import type { ReorderCalls } from "./rail-model.ts";
import { type DropEdge, dropTargetIndex, type OrderEntry, type OrderWrite, planReorder } from "./rail-order.ts";

/** Identifies a reorderable session group within a container: either its pinned sessions or its unpinned sessions. */
export type ReorderScope = `pinned:${WorkspaceId}` | `level:${WorkspaceId}`;

/** Level `workspace`'s pinned session reorder scope. */
export function pinnedLevelScope(workspace: WorkspaceId): ReorderScope {
	return `pinned:${workspace}`;
}

/** Level `workspace`'s unpinned session reorder scope. */
export function levelScope(workspace: WorkspaceId): ReorderScope {
	return `level:${workspace}`;
}

/** Drag state of a single session row within its scope. */
export type RowDragState = "dragging" | DropEdge | undefined;

/** Custom MIME type identifying an in-rail session reorder drag alongside the row's mention data. */
const SESSION_DRAG_TYPE = "application/x-pi-coding-session";

/** Fallback clear timeout after a write batch resolves, in case a row leaves or stand-ins don't push live marks. */
const SETTLE_CLEAR_MS = 1_500;

/** Only the setter is needed while writing marks. */
const NO_READ = [] as const;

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

/**
 * Per-rail store for drag indicators, optimistic order overrides, and queued `MyMarks` writes.
 * Subscribers are scoped per list (pending order) and per row (drag/drop indicator), so dragging or dropping in one
 * level never re-renders other levels or unaffected rows.
 */
export class RailReorderStore {
	readonly #pending = new Map<ReorderScope, PendingScope>();
	readonly #scopeListeners = new Map<ReorderScope, Set<() => void>>();
	readonly #rowListeners = new Map<string, Set<() => void>>();
	readonly #queueListeners = new Set<() => void>();
	readonly #queue: ReorderJob[] = [];
	#generation = 0;
	#drag: { readonly scope: ReorderScope; readonly session: WorkspaceId } | undefined;
	#indicator: { readonly scope: ReorderScope; readonly target: WorkspaceId; readonly edge: DropEdge } | undefined;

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

	readonly subscribeRow = (scope: ReorderScope, session: WorkspaceId, listener: () => void): (() => void) => {
		const key = rowKey(scope, session);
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

	readonly rowState = (scope: ReorderScope, session: WorkspaceId): RowDragState => {
		if (this.#drag?.scope === scope && this.#drag.session === session) return "dragging";
		if (this.#indicator?.scope === scope && this.#indicator.target === session) return this.#indicator.edge;
		return undefined;
	};

	readonly subscribeQueue = (listener: () => void): (() => void) => {
		this.#queueListeners.add(listener);
		return () => this.#queueListeners.delete(listener);
	};

	readonly hasWork = (): boolean => this.#queue.length > 0;

	/** Whether a session from `scope` is currently being dragged. */
	isDraggingScope(scope: ReorderScope): boolean {
		return this.#drag?.scope === scope;
	}

	/** Starts dragging `session` within `scope`. */
	startDrag(scope: ReorderScope, session: WorkspaceId): void {
		const prevDrag = this.#drag;
		const prevInd = this.#indicator;
		this.#drag = { scope, session };
		this.#indicator = undefined;
		if (prevDrag !== undefined) this.#notifyRow(prevDrag.scope, prevDrag.session);
		if (prevInd !== undefined) this.#notifyRow(prevInd.scope, prevInd.target);
		this.#notifyRow(scope, session);
	}

	/** Updates the drop indicator while hovering `target`'s `edge` within `scope`. */
	overRow(scope: ReorderScope, target: WorkspaceId, edge: DropEdge, ids: readonly WorkspaceId[]): boolean {
		if (this.#drag?.scope !== scope) return false;
		const valid = dropTargetIndex(ids, this.#drag.session, target, edge) !== undefined;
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
		if (prevDrag !== undefined) this.#notifyRow(prevDrag.scope, prevDrag.session);
		if (prevInd !== undefined) this.#notifyRow(prevInd.scope, prevInd.target);
	}

	/** Drops the dragged session onto `target`'s `edge` within `scope` and persists the resulting order. */
	dropOn(scope: ReorderScope, entries: readonly OrderEntry[], target: WorkspaceId, edge: DropEdge): void {
		const dragged = this.#drag?.scope === scope ? this.#drag.session : undefined;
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

	/** Pops the next write job, or `undefined` when idle. */
	shiftJob(): ReorderJob | undefined {
		const job = this.#queue.shift();
		if (job !== undefined) this.#notifyQueue();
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

	/** Rolls back an optimistic overlay when its write fails or `MyMarks` is unavailable. */
	markFailed(scope: ReorderScope, generation: number): void {
		const current = this.#pending.get(scope);
		if (current === undefined || current.generation !== generation) return;
		if (current.timer !== undefined) clearTimeout(current.timer);
		this.#pending.delete(scope);
		this.#notifyScope(scope);
	}

	/** Clears every queued job as failed (used when `MyMarks` itself cannot be held). */
	failAll(): void {
		while (this.#queue.length > 0) {
			const job = this.#queue.shift()!;
			this.markFailed(job.scope, job.generation);
		}
		this.#notifyQueue();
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

	/** Clears all timers on unmount. */
	dispose(): void {
		for (const entry of this.#pending.values()) {
			if (entry.timer !== undefined) clearTimeout(entry.timer);
		}
		this.#pending.clear();
		this.#queue.length = 0;
	}

	#notifyScope(scope: ReorderScope): void {
		const listeners = this.#scopeListeners.get(scope);
		if (listeners === undefined) return;
		for (const listener of listeners) listener();
	}

	#notifyRow(scope: ReorderScope, session: WorkspaceId): void {
		const listeners = this.#rowListeners.get(rowKey(scope, session));
		if (listeners === undefined) return;
		for (const listener of listeners) listener();
	}

	#notifyQueue(): void {
		for (const listener of this.#queueListeners) listener();
	}
}

function rowKey(scope: ReorderScope, session: WorkspaceId): string {
	return `${scope}\0${session}`;
}

const ReorderStoreContext = namedContext<RailReorderStore | undefined>(
	codingPlugin.id("rail-reorder-store"),
	undefined,
);

/** Provides the rail's reorder store and lazily writes queued order marks through `MyMarks`. */
export function RailReorderProvider({ children }: { readonly children: ReactNode }) {
	const [store] = useState(() => new RailReorderStore());
	useEffect(() => () => store.dispose(), [store]);
	return (
		<ReorderStoreContext value={store}>
			<ReorderWriter store={store} />
			{children}
		</ReorderStoreContext>
	);
}

/** Acquires `MyMarks` only while reorder writes are queued and flushes each batch in order. */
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

/** Clears `scope`'s settled optimistic overlay once `liveRows` reflect the written server marks. */
export function useReconcileOrder(scope: ReorderScope, liveRows: readonly OrderEntry[]): void {
	const store = useReorderStore();
	useEffect(() => {
		store?.reconcile(scope, liveRows);
	}, [store, scope, liveRows]);
}

/** This session row's drag/drop visual state (`"dragging" | "before" | "after" | undefined`). */
export function useRowDragState(scope: ReorderScope, session: WorkspaceId, enabled: boolean): RowDragState {
	const store = useReorderStore();
	const subscribe = useCallback(
		(listener: () => void) =>
			store === undefined || !enabled ? () => {} : store.subscribeRow(scope, session, listener),
		[store, scope, session, enabled],
	);
	const get = useCallback(
		() => (store === undefined || !enabled ? undefined : store.rowState(scope, session)),
		[store, scope, session, enabled],
	);
	return useSyncExternalStore(
		store === undefined || !enabled ? NOOP_SUBSCRIBE : subscribe,
		store === undefined || !enabled ? NO_PENDING : get,
	);
}

/** Computes whether `event.clientY` falls in the top or bottom half of the row's own line element. */
function edgeOf(event: DragEvent<HTMLElement>): DropEdge {
	const line =
		event.currentTarget.querySelector<HTMLElement>("[data-coding-row]")?.parentElement ?? event.currentTarget;
	const rect = line.getBoundingClientRect();
	return event.clientY < rect.top + rect.height / 2 ? "before" : "after";
}

/** Event handlers that make a session `<SideNavigation.Item>` drag-to-reorderable within `scope`. */
export function useSessionDragHandlers(
	scope: ReorderScope,
	session: WorkspaceId,
	entriesRef: RefObject<readonly OrderEntry[]>,
	enabled: boolean,
): {
	readonly onDragStart?: (event: DragEvent<HTMLElement>) => void;
	readonly onDragOver?: (event: DragEvent<HTMLElement>) => void;
	readonly onDrop?: (event: DragEvent<HTMLElement>) => void;
	readonly onDragEnd?: () => void;
} {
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

/** Menu reorder callbacks (`Move up` / `Move down`) supplied to the built-in row menu by its surrounding list. */
const SessionMoveContext = createContext<ReorderCalls | undefined>(undefined);

/** Provides `Move up` / `Move down` callbacks for one session row's menu. */
export const SessionMoveProvider = SessionMoveContext.Provider;

/** Reads `Move up` / `Move down` callbacks for the current session row, if it sits in a reorderable list. */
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
