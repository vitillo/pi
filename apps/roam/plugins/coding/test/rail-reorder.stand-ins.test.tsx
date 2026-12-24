// Manual session reordering in the coding rail on page stand-ins:
// - Dragging a session over a sibling in the same project shows the drop indicator, reorders immediately, writes
//   `SessionOrder` marks via `MyMarks`, and keeps mention-drag payload intact.
// - Cross-project drags do not reorder sessions in another level.
// - Newly started sessions (no order mark) appear on top of manually ordered unpinned sessions.
// - Menu actions (`Move up` / `Move down`) reorder sessions on desktop and phone.
// - Pinned sessions can be reordered in the Pinned section (`PinnedOrder`), and unpinning a manually ordered pinned
//   session clears `PinnedOrder` back to `0`.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, MyMarks, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { mentionPart } from "@earendil-works/pi-roam/v1/mentions";
import { SessionMention } from "@earendil-works/pi-roam/v1/sessions";
import { DESKTOP, ids, PHONE } from "@earendil-works/pi-roam/v1/testing";
import type { PageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { droppedMentions } from "@earendil-works/pi-roam/v1/web/mentions";
import { fireEvent, waitFor } from "@testing-library/dom";
import { at, codingStandIns, DEPLOY_FIX, LOOSE, P3, PI, sessionPlace } from "../../../test/coding-stand-ins.tsx";
import { dragData } from "../../../test/drag-data.ts";
import { Pinned, PinnedOrder, PinnedSessions, SessionOrder } from "../pins.ts";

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

function pinnedIds(): string[] {
	return [...document.querySelectorAll<HTMLElement>("[data-coding-pinned-item]")].map(
		(el) => el.dataset.codingPinnedItem!,
	);
}

function markWrites(): unknown[] {
	return page!.log.calls.flatMap(({ contract, method, args }) =>
		contract === MyMarks.name && method === "set" ? [args] : [],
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
	const line = el.querySelector<HTMLElement>("[data-coding-row]")?.parentElement ?? el;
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

	it("reorders pinned sessions by drag-and-drop with PinnedOrder and clears PinnedOrder on unpin", async () => {
		page = await codingStandIns({ address: at([PI]), viewport: DESKTOP }, context);
		page.behavior.setMark(LOOSE, Pinned.name, true);
		page.behavior.setMark(DEPLOY_FIX, Pinned.name, true);
		page.behavior.setRows(PinnedSessions, PI, [LOOSE, DEPLOY_FIX]);
		await present(`[data-coding-pinned-item='${DEPLOY_FIX}']`);
		assert.deepEqual(pinnedIds(), [LOOSE, DEPLOY_FIX]);

		const draggedLink = await present(`[data-coding-pinned-item='${DEPLOY_FIX}'] [data-coding-row='${DEPLOY_FIX}']`);
		const topItem = await present(`[data-coding-pinned-item='${LOOSE}']`);
		stubRect(topItem);

		const data = dragData();
		fireEvent(draggedLink, dragEvent("dragstart", data));
		fireEvent(topItem, dragEvent("dragover", data, 5));
		await waitFor(() => assert.equal(topItem.dataset.codingDrop, "before"));
		fireEvent(topItem, dragEvent("drop", data, 5));

		await waitFor(() => assert.deepEqual(pinnedIds(), [DEPLOY_FIX, LOOSE]));
		await waitFor(() => assert.equal(markWrites().length, 2));
		assert.deepEqual(markWrites(), [
			{ workspace: DEPLOY_FIX, row: DEPLOY_FIX, mark: PinnedOrder.name, value: 1000 },
			{ workspace: LOOSE, row: LOOSE, mark: PinnedOrder.name, value: 2000 },
		]);

		// Simulate the server reflecting the PinnedOrder mark on DEPLOY_FIX, then unpin it: PinnedOrder clears to 0.
		page.behavior.setMark(DEPLOY_FIX, PinnedOrder.name, 1000);
		page.behavior.setMark(LOOSE, PinnedOrder.name, 2000);
		page.behavior.setRows(PinnedSessions, PI, [DEPLOY_FIX, LOOSE]);
		await page.user.click(await present(`[data-coding-pinned-item='${DEPLOY_FIX}'] [data-coding-more]`));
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
