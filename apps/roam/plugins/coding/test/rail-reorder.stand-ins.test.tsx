// Manual session reordering in the rail on page stand-ins:
// - Dragging a session over a sibling in the same project shows the drop indicator, reorders immediately, writes
//   `SessionOrder` marks via `MyMarks`, and keeps mention-drag payload intact.
// - Cross-project drags do not reorder sessions in another level.
// - Newly started sessions (no order mark) appear on top of manually ordered unpinned sessions.
// - Menu actions (`Move up` / `Move down`) reorder sessions on desktop and phone.
// - Pinned sessions live at the top of their own container (Global or project), can be reordered among that
//   container's pinned sessions with `PinnedOrder` (never across pinned/unpinned boundary), and unpinning a manually
//   ordered pinned session clears `PinnedOrder` back to `0`.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, MyMarks, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import { mentionPart, WorkspaceMention } from "@earendil-works/pi-roam/v1/mentions";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { SessionMention } from "@earendil-works/pi-roam/v1/sessions";
import { DESKTOP, ids, PHONE } from "@earendil-works/pi-roam/v1/testing";
import type { PageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { droppedMentions } from "@earendil-works/pi-roam/v1/web/mentions";
import { fireEvent, waitFor } from "@testing-library/dom";
import { at, codingStandIns, DEPLOY_FIX, LOOSE, P3, PI, sessionPlace } from "../../../test/coding-stand-ins.tsx";
import { dragData } from "../../../test/drag-data.ts";
import { Pinned, PinnedOrder, SessionOrder, TopLevelOrder } from "../pins.ts";
import { TOP_LEVEL_SESSIONS_SLOT } from "../rail-order.ts";

let page: PageStandIns | undefined;

afterEach(async () => {
	await page?.close(context);
	page = undefined;
});

function present(selector: string): Promise<HTMLElement> {
	return waitFor(() => {
		const found = document.querySelector<HTMLElement>(selector);
		assert.ok(found !== null, `${selector} there`);
		return found;
	});
}

function sessionIdsInLevel(level: WorkspaceId): string[] {
	return [
		...document.querySelectorAll<HTMLElement>(
			`[data-coding-level='${level}'] > ul > [data-coding-item-of='session']`,
		),
	].map((el) => el.dataset.codingItem!);
}

function pinnedIdsInLevel(level: WorkspaceId): string[] {
	return [
		...document.querySelectorAll<HTMLElement>(
			`[data-coding-level='${level}'] > ul > [data-coding-item-of='session'][data-coding-pinned]`,
		),
	].map((el) => el.dataset.codingItem!);
}

function markWrites(): unknown[] {
	return page!.log.calls.flatMap(({ contract, method, args }) =>
		contract === MyMarks.name && method === "set" ? [args] : [],
	);
}

function topLevelOrderWrites(): unknown[] {
	return page!.log.calls.flatMap(({ contract, method, params, args }) =>
		contract === MyPreferences.name &&
		method === "set" &&
		(params as { readonly key?: string }).key === TopLevelOrder.name
			? [args]
			: [],
	);
}

function directItemIdsInLevel(level: WorkspaceId): string[] {
	return [...document.querySelectorAll<HTMLElement>(`[data-coding-level='${level}'] > ul > [data-coding-item]`)].map(
		(el) => el.dataset.codingItem!,
	);
}

/** Builds a bubbling drag event with `clientY` preserved in jsdom (where `DragEvent` is absent). */
function dragEvent(type: "dragstart" | "dragover" | "drop", dataTransfer: ReturnType<typeof dragData>, clientY = 0) {
	const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
	Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
	return event;
}

/** Stubs a row's bounding rect (top=0, height=40) so clientY=5 is "before" and clientY=35 is "after". */
function stubRect(el: HTMLElement): void {
	const marker = el.querySelector<HTMLElement>("[data-coding-row], [data-coding-thing], [data-coding-inert]");
	const line = marker === null ? el : marker.hasAttribute("data-coding-inert") ? marker : (marker.parentElement ?? el);
	line.getBoundingClientRect = () =>
		({
			top: 0,
			bottom: 40,
			height: 40,
			left: 0,
			right: 200,
			width: 200,
			x: 0,
			y: 0,
			toJSON: () => ({}),
		}) as DOMRect;
}

describe("manual session reordering in the rail", () => {
	it("reorders unpinned sessions in a project by drag-and-drop while keeping mention drag intact (desktop)", async () => {
		const s2 = ids.session("s-two");
		const s3 = ids.session("s-three");
		page = await codingStandIns(
			{
				address: at([PI, P3]),
				viewport: DESKTOP,
				builtIns: ["sessions"],
				inP3: [sessionPlace(s2, "Second task"), sessionPlace(s3, "Third task")],
			},
			context,
		);
		await present(`[data-coding-row='${s3}']`);
		const beforeOrder = sessionIdsInLevel(P3);
		assert.equal(beforeOrder.length, 3);
		const firstId = beforeOrder[0]!;
		const lastId = beforeOrder[2]!;

		const draggedLink = await present(`[data-coding-row='${lastId}']`);
		const firstItem = await present(`[data-coding-item='${firstId}']`);
		stubRect(firstItem);

		const data = dragData();
		fireEvent(draggedLink, dragEvent("dragstart", data));
		// Mention drag payload stays intact alongside session reorder drag.
		assert.equal(data.effectAllowed, "copyMove");
		assert.deepEqual(droppedMentions(data as DataTransfer)?.mentions[0]?.type, SessionMention.name);
		await waitFor(() =>
			assert.equal(
				document.querySelector(`[data-coding-item='${lastId}']`)?.hasAttribute("data-coding-dragging"),
				true,
			),
		);

		fireEvent(firstItem, dragEvent("dragover", data, 5));
		await waitFor(() => assert.equal(firstItem.dataset.codingDrop, "before"));
		assert.equal(data.dropEffect, "move");

		fireEvent(firstItem, dragEvent("drop", data, 5));
		// Optimistic reorder moves the dropped row to the top immediately.
		await waitFor(() => assert.deepEqual(sessionIdsInLevel(P3), [lastId, firstId, beforeOrder[1]!]));
		assert.equal(firstItem.dataset.codingDrop, undefined);

		// Marks are persisted to MyMarks for all three sessions on the first reorder.
		await waitFor(() => assert.equal(markWrites().length, 3));
		assert.deepEqual(markWrites(), [
			{ workspace: lastId, row: lastId, mark: SessionOrder.name, value: 1000 },
			{ workspace: firstId, row: firstId, mark: SessionOrder.name, value: 2000 },
			{ workspace: beforeOrder[1]!, row: beforeOrder[1]!, mark: SessionOrder.name, value: 3000 },
		]);
		assert.deepEqual(page.errors, []);
	});

	it("ignores cross-level drags so a project session cannot drop onto a root session", async () => {
		const s2 = ids.session("s-two");
		page = await codingStandIns(
			{
				address: at([PI, P3]),
				viewport: DESKTOP,
				inP3: [sessionPlace(s2, "Second task")],
			},
			context,
		);
		const p3Row = await present(`[data-coding-row='${DEPLOY_FIX}']`);
		const rootItem = await present(`[data-coding-item='${LOOSE}']`);
		stubRect(rootItem);

		const data = dragData();
		fireEvent(p3Row, dragEvent("dragstart", data));
		fireEvent(rootItem, dragEvent("dragover", data, 5));
		assert.equal(rootItem.dataset.codingDrop, undefined);
		fireEvent(rootItem, dragEvent("drop", data, 5));
		assert.deepEqual(markWrites(), []);
		assert.deepEqual(page.errors, []);
	});

	it("reorders sessions from the row menu (Move up / Move down) on phone and desktop", async () => {
		const s2 = ids.session("s-two");
		page = await codingStandIns(
			{
				address: at([PI, P3]),
				viewport: PHONE,
				inP3: [sessionPlace(s2, "Second task")],
			},
			context,
		);
		// Open the drawer on phone.
		await page.user.click(await present("[data-coding-rail-open]"));
		await present(`[data-coding-row='${s2}']`);
		const [topId, bottomId] = sessionIdsInLevel(P3);
		assert.ok(topId && bottomId);

		// Bottom row offers Move up, not Move down.
		await page.user.click(await present(`[data-coding-item='${bottomId}'] [data-coding-more]`));
		const moveUp = await present("[data-coding-menu-sheet] [data-coding-action='pi.coding.move-up']");
		assert.equal(document.querySelector("[data-coding-menu-sheet] [data-coding-action='pi.coding.move-down']"), null);
		await page.user.click(moveUp);

		await waitFor(() => assert.deepEqual(sessionIdsInLevel(P3), [bottomId, topId]));
		await waitFor(() => assert.equal(markWrites().length, 2));
		assert.deepEqual(markWrites(), [
			{ workspace: bottomId, row: bottomId, mark: SessionOrder.name, value: 1000 },
			{ workspace: topId, row: topId, mark: SessionOrder.name, value: 2000 },
		]);
		assert.deepEqual(page.errors, []);
	});

	it("reorders pinned sessions within their own project with PinnedOrder, blocks drags across pinned/unpinned, and clears PinnedOrder on unpin", async () => {
		const s2 = ids.session("s-two");
		const s3 = ids.session("s-three");
		page = await codingStandIns(
			{
				address: at([PI, P3]),
				viewport: DESKTOP,
				inP3: [
					{ ...sessionPlace(s2, "Second pinned"), facts: { touchedAt: ids.epochMs(200) } },
					{ ...sessionPlace(s3, "Unpinned newer"), facts: { touchedAt: ids.epochMs(500) } },
				],
			},
			context,
		);
		page.behavior.setMark(DEPLOY_FIX, Pinned.name, true);
		page.behavior.setMark(s2, Pinned.name, true);
		await present(`[data-coding-item='${DEPLOY_FIX}'][data-coding-pinned]`);
		await present(`[data-coding-item='${s2}'][data-coding-pinned]`);
		// Pinned sessions appear at the top of P3 above the newer unpinned session, and NEVER at PI (global).
		assert.deepEqual(pinnedIdsInLevel(P3), [s2, DEPLOY_FIX]);
		assert.deepEqual(sessionIdsInLevel(P3), [s2, DEPLOY_FIX, s3]);
		assert.deepEqual(sessionIdsInLevel(PI), [LOOSE]);

		// Dragging a pinned session onto an unpinned sibling in the same project is ignored (separate scopes).
		const unpinnedItem = await present(`[data-coding-item='${s3}']`);
		const draggedLink = await present(`[data-coding-item='${DEPLOY_FIX}'] [data-coding-row='${DEPLOY_FIX}']`);
		stubRect(unpinnedItem);
		const crossData = dragData();
		fireEvent(draggedLink, dragEvent("dragstart", crossData));
		fireEvent(unpinnedItem, dragEvent("dragover", crossData, 5));
		assert.equal(unpinnedItem.dataset.codingDrop, undefined);
		fireEvent(unpinnedItem, dragEvent("drop", crossData, 5));
		assert.deepEqual(markWrites(), []);

		// Dragging DEPLOY_FIX before s2 reorders pinned sessions within P3 using PinnedOrder.
		const topPinned = await present(`[data-coding-item='${s2}']`);
		stubRect(topPinned);
		const data = dragData();
		fireEvent(draggedLink, dragEvent("dragstart", data));
		fireEvent(topPinned, dragEvent("dragover", data, 5));
		await waitFor(() => assert.equal(topPinned.dataset.codingDrop, "before"));
		fireEvent(topPinned, dragEvent("drop", data, 5));

		await waitFor(() => assert.deepEqual(sessionIdsInLevel(P3), [DEPLOY_FIX, s2, s3]));
		await waitFor(() => assert.equal(markWrites().length, 2));
		assert.deepEqual(markWrites(), [
			{ workspace: DEPLOY_FIX, row: DEPLOY_FIX, mark: PinnedOrder.name, value: 1000 },
			{ workspace: s2, row: s2, mark: PinnedOrder.name, value: 2000 },
		]);

		// Simulate the server reflecting the PinnedOrder mark on DEPLOY_FIX, then unpin it: PinnedOrder clears to 0.
		page.behavior.setMark(DEPLOY_FIX, PinnedOrder.name, 1000);
		page.behavior.setMark(s2, PinnedOrder.name, 2000);
		await page.user.click(await present(`[data-coding-item='${DEPLOY_FIX}'] [data-coding-more]`));
		await page.user.click(await present("[data-coding-menu] [data-coding-action='pi.coding.unpin']"));
		await waitFor(() => assert.equal(markWrites().length, 4));
		assert.deepEqual(markWrites().slice(2), [
			{ workspace: DEPLOY_FIX, row: DEPLOY_FIX, mark: Pinned.name, value: false },
			{ workspace: DEPLOY_FIX, row: DEPLOY_FIX, mark: PinnedOrder.name, value: 0 },
		]);
		assert.deepEqual(page.errors, []);
	});

	it("keeps mentions working cleanly when a project session row is dragged with SessionMention", async () => {
		const s2 = ids.session("s-two");
		page = await codingStandIns(
			{
				address: at([PI, P3]),
				viewport: DESKTOP,
				builtIns: ["sessions"],
				inP3: [sessionPlace(s2, "Second task")],
			},
			context,
		);
		const link = await present(`[data-coding-row='${s2}']`);
		const data = dragData();
		fireEvent.dragStart(link, { dataTransfer: data });
		assert.deepEqual(droppedMentions(data as DataTransfer), {
			from: s2,
			mentions: [mentionPart(SessionMention, { session: s2 }, "Second task")],
		});
		assert.deepEqual(page.errors, []);
	});
});

describe("top-level item reordering in the rail", () => {
	it("drags top-level places and content things across each other, persists TopLevelOrder, and keeps mention drag intact", async () => {
		const board = ids.thing("th-board");
		const home = ids.workspace("ws-home");
		page = await codingStandIns(
			{
				address: at([PI, P3]),
				viewport: DESKTOP,
				builtIns: ["markdown-documents"],
				kinds: [DocumentKind],
				thingsInPi: [{ thing: board, kind: DocumentKind.name, name: "Kanban board" }],
				inPi: [{ workspace: home, kind: Project.name, name: "Home", children: [] }],
			},
			context,
		);
		await present(`[data-coding-thing='${board}']`);
		await present(`[data-coding-row='${home}']`);
		// Default root order: content things, root sessions, places (alphabetical: Home before p3).
		assert.deepEqual(directItemIdsInLevel(PI), [board, LOOSE, home, P3]);

		// Drag P3 (expanded project) before Kanban board (content thing).
		const p3Link = await present(`[data-coding-row='${P3}']`);
		const boardItem = await present(`[data-coding-item='${board}']`);
		stubRect(boardItem);

		const data = dragData();
		fireEvent(p3Link, dragEvent("dragstart", data));
		assert.equal(data.effectAllowed, "copyMove");
		assert.deepEqual(droppedMentions(data as DataTransfer)?.mentions[0]?.type, WorkspaceMention.name);
		await waitFor(() =>
			assert.equal(document.querySelector(`[data-coding-item='${P3}']`)?.hasAttribute("data-coding-dragging"), true),
		);

		fireEvent(boardItem, dragEvent("dragover", data, 5));
		await waitFor(() => assert.equal(boardItem.dataset.codingDrop, "before"));
		assert.equal(data.dropEffect, "move");

		fireEvent(boardItem, dragEvent("drop", data, 5));
		await waitFor(() => assert.deepEqual(directItemIdsInLevel(PI), [P3, board, LOOSE, home]));
		// Expanded child session inside P3 stays mounted intact.
		assert.ok(document.querySelector(`[data-coding-row='${DEPLOY_FIX}']`) !== null);
		assert.equal(boardItem.dataset.codingDrop, undefined);

		await waitFor(() => assert.equal(topLevelOrderWrites().length, 1));
		assert.deepEqual(topLevelOrderWrites(), [
			{ version: 1, value: { [PI]: [P3, board, TOP_LEVEL_SESSIONS_SLOT, home] } },
		]);
		assert.deepEqual(page.errors, []);
	});

	it("restores saved TopLevelOrder on load and ignores child session drags on top-level items", async () => {
		const board = ids.thing("th-board");
		const home = ids.workspace("ws-home");
		page = await codingStandIns(
			{
				address: at([PI, P3]),
				viewport: DESKTOP,
				builtIns: ["markdown-documents"],
				kinds: [DocumentKind],
				thingsInPi: [{ thing: board, kind: DocumentKind.name, name: "Kanban board" }],
				inPi: [{ workspace: home, kind: Project.name, name: "Home", children: [] }],
				preferences: [[TopLevelOrder, { [PI]: [home, P3, board, TOP_LEVEL_SESSIONS_SLOT] }]],
			},
			context,
		);
		await present(`[data-coding-thing='${board}']`);
		await present(`[data-coding-row='${home}']`);
		assert.deepEqual(directItemIdsInLevel(PI), [home, P3, board, LOOSE]);

		// Dragging a session inside P3 onto Home does not trigger top-level drop indicator or preference writes.
		const childSessionLink = await present(`[data-coding-row='${DEPLOY_FIX}']`);
		const homeItem = await present(`[data-coding-item='${home}']`);
		stubRect(homeItem);
		const data = dragData();
		fireEvent(childSessionLink, dragEvent("dragstart", data));
		fireEvent(homeItem, dragEvent("dragover", data, 5));
		assert.equal(homeItem.dataset.codingDrop, undefined);
		fireEvent(homeItem, dragEvent("drop", data, 5));
		assert.deepEqual(topLevelOrderWrites(), []);
		assert.deepEqual(page.errors, []);
	});

	it("reorders top-level content things and places from the row menu (Move up / Move down) on phone", async () => {
		const board = ids.thing("th-board");
		const home = ids.workspace("ws-home");
		page = await codingStandIns(
			{
				address: at([PI, P3]),
				viewport: PHONE,
				builtIns: ["markdown-documents"],
				kinds: [DocumentKind],
				thingsInPi: [{ thing: board, kind: DocumentKind.name, name: "Kanban board" }],
				inPi: [{ workspace: home, kind: Project.name, name: "Home", children: [] }],
			},
			context,
		);
		await page.user.click(await present("[data-coding-rail-open]"));
		await present(`[data-coding-thing='${board}']`);
		await present(`[data-coding-row='${home}']`);
		assert.deepEqual(directItemIdsInLevel(PI), [board, LOOSE, home, P3]);

		// Top item (content thing) offers Move down, not Move up.
		await page.user.click(await present(`[data-coding-item='${board}'] [data-coding-more]`));
		const moveDown = await present("[data-coding-menu-sheet] [data-coding-action='pi.coding.move-down']");
		assert.equal(document.querySelector("[data-coding-menu-sheet] [data-coding-action='pi.coding.move-up']"), null);
		await page.user.click(moveDown);

		await waitFor(() => assert.deepEqual(directItemIdsInLevel(PI), [LOOSE, home, board, P3]));
		await waitFor(() => assert.equal(topLevelOrderWrites().length, 1));
		assert.deepEqual(topLevelOrderWrites(), [
			{ version: 1, value: { [PI]: [TOP_LEVEL_SESSIONS_SLOT, home, board, P3] } },
		]);
		assert.deepEqual(page.errors, []);
	});
});
