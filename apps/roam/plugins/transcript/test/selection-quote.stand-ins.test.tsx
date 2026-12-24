// Selection-to-quote bubble, inline comment popover, and editable quote chips (`selection-quote.tsx`, `chips.tsx`,
// `composer.tsx`) on page stand-ins (`transcript-stand-ins.tsx`).

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, sessionOf } from "@earendil-works/pi-roam/v1";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import type { StandInAnswers } from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import { quotedValue, toParts } from "../chips.tsx";
import { Transcript } from "../contract.web.ts";
import { messageParts } from "../quote-text.ts";
import { placeFloatingBox } from "../selection-quote.tsx";
import { type TranscriptWorld, transcriptWorld } from "./transcript-stand-ins.tsx";

const deploy = ids.workspace("deploy-selection-quote");

let w: TranscriptWorld | undefined;

afterEach(async () => {
	const opened = w;
	w = undefined;
	if (opened === undefined) return;
	await opened.close(context);
});

/** Waits until `needle` is rendered inside `[data-transcript-markdown]`, selects it across text nodes, and fires `selectionchange`. */
async function selectText(needle: string): Promise<void> {
	await waitFor(
		() => {
			const markdowns = document.querySelectorAll("[data-transcript-markdown]");
			for (const root of markdowns) {
				const nodes: { readonly node: Text; readonly start: number; readonly end: number }[] = [];
				let combined = "";
				const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
				for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
					const value = node.nodeValue ?? "";
					if (value === "") continue;
					const start = combined.length;
					combined += value;
					nodes.push({ node: node as Text, start, end: combined.length });
				}
				const matchStart = combined.indexOf(needle);
				if (matchStart < 0) continue;
				const matchEnd = matchStart + needle.length;
				const startEntry = nodes.find((entry) => matchStart >= entry.start && matchStart < entry.end);
				const endEntry = nodes.find((entry) => matchEnd > entry.start && matchEnd <= entry.end);
				if (startEntry === undefined || endEntry === undefined) continue;
				const range = document.createRange();
				range.setStart(startEntry.node, matchStart - startEntry.start);
				range.setEnd(endEntry.node, matchEnd - endEntry.start);
				const selection = window.getSelection();
				assert.ok(selection !== null, "window selection");
				selection.removeAllRanges();
				selection.addRange(range);
				document.dispatchEvent(new Event("selectionchange"));
				return;
			}
			const found = [...markdowns].map((el) => el.textContent).join(" | ");
			assert.fail(
				`Text not found in transcript: ${needle} (markdowns=${markdowns.length}, text=${JSON.stringify(found)})`,
			);
		},
		{ timeout: 3000 },
	);
}

describe("selection quote serialization and placement", () => {
	it("serializes multiple annotated selection quote chips into alternating quotes and questions", () => {
		const first = quotedValue(
			{ kind: "selection", markdown: "Chrome drops intermediate frames.", comment: "How does backpressure work?" },
			[],
		);
		const second = quotedValue(
			{ kind: "selection", markdown: "Binary WebSocket message.", comment: "Why binary instead of JSON?" },
			first,
		);
		const parts = toParts([...first, ...second]);
		assert.equal(parts.length, 1);
		const text = parts[0];
		assert.equal(typeof text, "string");
		assert.deepEqual(
			messageParts(text as string).map((part) => ({ kind: part.kind, text: part.text })),
			[
				{ kind: "quote", text: "Chrome drops intermediate frames." },
				{ kind: "text", text: "How does backpressure work?" },
				{ kind: "quote", text: "Binary WebSocket message." },
				{ kind: "text", text: "Why binary instead of JSON?" },
			],
		);
	});

	it("flips and clamps the floating box inside viewport edges", () => {
		const topEdge = placeFloatingBox({
			anchor: { left: 10, top: 4, right: 110, bottom: 24, width: 100, height: 20 },
			width: 120,
			height: 36,
			viewportWidth: 800,
			viewportHeight: 600,
			preferAbove: true,
		});
		assert.equal(topEdge.left, 8);
		assert.equal(topEdge.top, 32);

		const bottomEdge = placeFloatingBox({
			anchor: { left: 750, top: 560, right: 790, bottom: 580, width: 40, height: 20 },
			width: 300,
			height: 180,
			viewportWidth: 800,
			viewportHeight: 600,
			preferAbove: false,
		});
		assert.equal(bottomEdge.left, 492);
		assert.equal(bottomEdge.top, 372);
	});
});

describe("selection quote bubble and inline comment form", () => {
	it("collects multiple annotated quotes into the composer and sends them together", async () => {
		const submitted: string[] = [];
		const answers: StandInAnswers = ({ method, args }) => {
			if (method === "submit") {
				const parts = (args as { parts: readonly (string | { label: string })[] }).parts;
				submitted.push(parts.map((part) => (typeof part === "string" ? part : `@${part.label}`)).join(""));
			}
			return null;
		};
		w = await transcriptWorld(
			{ sessions: [{ session: deploy, name: "Deploy fix" }], query: `?session=${deploy}`, answers },
			context,
		);
		await w.conversations.get(deploy)!.writes.answer(
			{
				text: "Flow control uses ACKs for backpressure.\n\nBinary WebSocket frames avoid JSON overhead.",
			},
			context,
		);
		w.show();
		await waitFor(() => assert.ok(document.querySelector("[data-composer] [data-message]") !== null));

		// Highlight first passage -> quote bubble appears -> open form -> add question with Enter.
		await selectText("Flow control uses ACKs for backpressure.");
		const firstBubble = await waitFor(() => {
			const el = document.querySelector<HTMLButtonElement>("[data-selection-quote-trigger]");
			assert.ok(el !== null, "floating quote bubble");
			return el;
		});
		await w.page.user.click(firstBubble);

		const firstInput = await waitFor(() => {
			const el = document.querySelector<HTMLTextAreaElement>("[data-selection-quote-input]");
			assert.ok(el !== null, "inline comment textarea");
			return el;
		});
		await w.page.user.type(firstInput, "What happens when ACKs lag?{Enter}");

		await waitFor(() => {
			assert.equal(document.querySelector("[data-selection-quote-form]"), null, "form closed after Add");
			const chips = document.querySelectorAll('[data-message] [data-chip-kind="quote"]');
			assert.equal(chips.length, 1);
			assert.ok(
				chips[0]!.querySelector("[data-quote-comment]")?.textContent?.includes("What happens when ACKs lag?"),
			);
		});
		assert.equal(submitted.length, 0, "Add keeps the quote in the composer without sending yet");

		// Highlight second passage -> open form -> type question -> Send immediately.
		await selectText("Binary WebSocket frames avoid JSON overhead.");
		const secondBubble = await waitFor(() => {
			const el = document.querySelector<HTMLButtonElement>("[data-selection-quote-trigger]");
			assert.ok(el !== null, "second floating quote bubble");
			return el;
		});
		await w.page.user.click(secondBubble);

		const secondInput = await waitFor(() => {
			const el = document.querySelector<HTMLTextAreaElement>("[data-selection-quote-input]");
			assert.ok(el !== null, "second inline comment textarea");
			return el;
		});
		await w.page.user.type(secondInput, "How big are typical frames?");
		await w.page.user.click(document.querySelector<HTMLButtonElement>("[data-selection-quote-send]")!);

		await waitFor(() => assert.equal(submitted.length, 1));
		assert.deepEqual(
			messageParts(submitted[0]!).map((part) => ({ kind: part.kind, text: part.text })),
			[
				{ kind: "quote", text: "Flow control uses ACKs for backpressure." },
				{ kind: "text", text: "What happens when ACKs lag?" },
				{ kind: "quote", text: "Binary WebSocket frames avoid JSON overhead." },
				{ kind: "text", text: "How big are typical frames?" },
			],
		);
	});

	it("edits an existing quote chip comment in the composer and confirms before discarding dirty inline input", async () => {
		const submitted: string[] = [];
		const answers: StandInAnswers = ({ method, args }) => {
			if (method === "submit") {
				const parts = (args as { parts: readonly (string | { label: string })[] }).parts;
				submitted.push(parts.map((part) => (typeof part === "string" ? part : `@${part.label}`)).join(""));
			}
			return null;
		};
		w = await transcriptWorld(
			{ sessions: [{ session: deploy, name: "Deploy fix" }], query: `?session=${deploy}`, answers },
			context,
		);
		await w.conversations
			.get(deploy)!
			.writes.answer({ text: "Chrome JPEG-encodes the viewport on each repaint." }, context);
		w.show();
		await waitFor(() => assert.ok(document.querySelector("[data-composer] [data-message]") !== null));

		// Dirty Escape asks for confirmation; Discard closes without inserting a chip.
		await selectText("Chrome JPEG-encodes the viewport");
		await w.page.user.click(
			await waitFor(() => {
				const el = document.querySelector<HTMLButtonElement>("[data-selection-quote-trigger]");
				assert.ok(el !== null);
				return el;
			}),
		);
		const input = await waitFor(() => {
			const el = document.querySelector<HTMLTextAreaElement>("[data-selection-quote-input]");
			assert.ok(el !== null);
			return el;
		});
		await w.page.user.type(input, "Temporary draft{Escape}");
		const discardButton = await waitFor(() => {
			const el = document.querySelector<HTMLButtonElement>("[data-selection-quote-discard]");
			assert.ok(el !== null, "discard confirmation button");
			return el;
		});
		await w.page.user.click(discardButton);
		await waitFor(() => assert.equal(document.querySelector("[data-selection-quote-form]"), null));
		assert.equal(document.querySelectorAll('[data-message] [data-chip-kind="quote"]').length, 0);

		// Add a quote with comment, then edit the comment from the composer chip.
		await selectText("Chrome JPEG-encodes the viewport");
		await w.page.user.click(
			await waitFor(() => {
				const el = document.querySelector<HTMLButtonElement>("[data-selection-quote-trigger]");
				assert.ok(el !== null);
				return el;
			}),
		);
		const secondInput = await waitFor(() => {
			const el = document.querySelector<HTMLTextAreaElement>("[data-selection-quote-input]");
			assert.ok(el !== null);
			return el;
		});
		await w.page.user.type(secondInput, "Initial question{Enter}");

		const editButton = await waitFor(() => {
			const el = document.querySelector<HTMLButtonElement>("[data-quote-edit]");
			assert.ok(el !== null, "edit button on quote chip");
			return el;
		});
		await w.page.user.click(editButton);

		const editorInput = await waitFor(() => {
			const el = document.querySelector<HTMLTextAreaElement>("[data-quote-editor-input]");
			assert.ok(el !== null, "chip comment editor textarea");
			return el;
		});
		await w.page.user.clear(editorInput);
		await w.page.user.type(editorInput, "Updated question{Enter}");

		await waitFor(() => {
			assert.equal(
				document.querySelector('[data-chip-kind="quote"] [data-quote-comment]')?.textContent,
				"Updated question",
			);
		});

		await w.page.user.click(document.querySelector<HTMLButtonElement>("[data-composer-send]")!);
		await waitFor(() => assert.equal(submitted.length, 1));
		assert.deepEqual(
			messageParts(submitted[0]!).map((part) => ({ kind: part.kind, text: part.text })),
			[
				{ kind: "quote", text: "Chrome JPEG-encodes the viewport" },
				{ kind: "text", text: "Updated question" },
			],
		);
	});

	it("does not show the selection quote bubble when onQuote is omitted", async () => {
		w = await transcriptWorld(
			{
				sessions: [{ session: deploy, name: "Deploy fix" }],
				query: `?session=${deploy}`,
			},
			context,
		);
		await w.conversations.get(deploy)!.writes.answer({ text: "Read-only transcript text." }, context);
		w.page.render(<Transcript conversation={ROOT_CONVERSATION} session={sessionOf(deploy)} />);
		await selectText("Read-only transcript text.");
		assert.equal(document.querySelector("[data-selection-quote-bubble]"), null);
		assert.deepEqual(w.page.errors, []);
	});
});
