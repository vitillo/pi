// The steps view's run (`steps-view.tsx`, `Steps`) on page stand-ins, counting renders: with 20 settled steps, a later
// run's start and end render none of them (each step a memo, a settled call's status its result's), and a step
// appended to a going run renders that step alone. While a run goes on its newest running call is open until the reader
// opens or closes a step. A run the loaded entries don't hold is further back, with Load earlier and Retry on failure,
// never "Press a run…".

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import type { EntryRecord, TranscriptItem } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { LiveStore } from "../live-store.ts";
import { Steps, StepsTimelineView } from "../steps-view.tsx";
import { TranscriptContext, type TranscriptShared, useLiveSlice } from "../transcript-context.ts";

/** A live store flushed by the test, not by frames. */
function liveStore(): { readonly live: LiveStore; readonly flush: () => void } {
	let frame: (() => void) | undefined;
	const live = new LiveStore((flush) => {
		frame = flush;
		return () => {
			frame = undefined;
		};
	});
	return {
		live,
		flush: () => {
			const run = frame;
			frame = undefined;
			run?.();
		},
	};
}

let id = 0;

/** A committed entry of `kind` with its model message. */
function entry(kind: string, model: object): TranscriptItem {
	// Only the fields the rows read, as `rows.test.ts` builds them.
	return { kind: "entry", entry: { id: ++id, conversationId: 1, kind, model: [model] } as unknown as EntryRecord };
}

/** An answer calling `calls`, by id. */
function calling(calls: readonly string[]): TranscriptItem {
	return entry("pi.assistant", {
		role: "assistant",
		content: calls.map((call) => ({ type: "toolCall", id: call, name: "bash", arguments: { command: call } })),
		stopReason: "toolUse",
		timestamp: 1000 + id,
	});
}

/** Call `call`'s result. */
function result(call: string): TranscriptItem {
	return entry("pi.tool-result", {
		role: "toolResult",
		toolCallId: call,
		toolName: "bash",
		content: [{ type: "text", text: "ok" }],
		isError: false,
	});
}

/** A conversation's items as the model gives them, set by the test. */
function items(first: readonly TranscriptItem[]) {
	let now = first;
	const listeners = new Set<() => void>();
	return {
		subscribe: (listener: () => void) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		items: () => now,
		set: (next: readonly TranscriptItem[]) => {
			now = next;
			for (const listener of listeners) listener();
		},
	};
}

/** Whether a run goes on, shown: the change has reached the page once it shows. */
function Busy() {
	return <output data-busy="">{String(useLiveSlice("busy"))}</output>;
}

describe("the steps view's run", () => {
	it("renders no settled step at a later run's start or end; an appended step renders alone", async () => {
		id = 0;
		const calls = Array.from({ length: 20 }, (_, at) => `c${at}`);
		const first = [
			entry("pi.user", { role: "user", content: "go", timestamp: 1 }),
			calling(calls),
			...calls.map(result),
		];
		const { live, flush } = liveStore();
		const conversation = items(first);
		// The run reads the shared parts' model (items, where earlier entries stand, live slices) and session; no
		// pictures here.
		const shared = {
			model: { live, subscribe: conversation.subscribe, items: conversation.items, earlier: () => "start" },
			session: ids.session("session"),
			conversation: ids.conversation("1"),
		} as unknown as TranscriptShared;
		const page = await pageStandIns({}, context);
		try {
			page.render(
				<TranscriptContext value={shared}>
					<Steps spot={{ conversation: ids.conversation("1"), run: "c0" }} />
					<Busy />
				</TranscriptContext>,
			);
			await waitFor(() => assert.equal(document.querySelectorAll("[data-transcript-step]").length, 20));
			page.rendered("CallStep");
			page.rendered("CallItem");
			live.set({ "pi.live": { run: { taskId: 1, inputs: [], turns: 1 } } });
			flush();
			await waitFor(() => assert.equal(document.querySelector("[data-busy]")?.textContent, "true"));
			assert.deepEqual(page.rendered("CallStep"), [], "no step at a run's start");
			assert.deepEqual(page.rendered("CallItem"), []);
			// The run goes on: its next answer calls a 21st step, settled.
			conversation.set([...first, calling(["c20"]), result("c20")]);
			await waitFor(() => assert.equal(document.querySelectorAll("[data-transcript-step]").length, 21));
			assert.deepEqual(page.rendered("CallStep"), ["c20"], "the appended step alone");
			live.set({ "pi.live": {} });
			flush();
			await waitFor(() => assert.equal(document.querySelector("[data-busy]")?.textContent, "false"));
			assert.deepEqual(page.rendered("CallStep"), [], "no step at its end");
			assert.deepEqual(page.errors, []);
		} finally {
			await page.close(context);
		}
	});

	it("describes a thought by its first line's plain words: markers out, snake_case and code spans kept", async () => {
		id = 0;
		const first = [
			entry("pi.user", { role: "user", content: "go", timestamp: 1 }),
			entry("pi.assistant", {
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "I'll **check** `pi__things__workspace` and model_provider.\nMore." },
					{ type: "toolCall", id: "c0", name: "bash", arguments: { command: "ls" } },
				],
				stopReason: "toolUse",
				timestamp: 1000,
			}),
			result("c0"),
		];
		const { live } = liveStore();
		const conversation = items(first);
		const shared = {
			model: { live, subscribe: conversation.subscribe, items: conversation.items, earlier: () => "start" },
			session: ids.session("session"),
			conversation: ids.conversation("1"),
		} as unknown as TranscriptShared;
		const page = await pageStandIns({}, context);
		try {
			page.render(
				<TranscriptContext value={shared}>
					<Steps spot={{ conversation: ids.conversation("1"), run: "c0" }} />
				</TranscriptContext>,
			);
			const thought = await waitFor(() => {
				const step = document.querySelector('[data-transcript-step="thought"]');
				assert.ok(step !== null);
				return step;
			});
			assert.match(thought.textContent ?? "", /I'll check pi__things__workspace and model_provider\./);
			assert.deepEqual(page.errors, []);
		} finally {
			await page.close(context);
		}
	});

	it("opens the newest running call as the run goes on, until the reader opens or closes a step", async () => {
		id = 0;
		const first = [entry("pi.user", { role: "user", content: "go", timestamp: 1 }), calling(["c0"])];
		const { live, flush } = liveStore();
		const conversation = items(first);
		const shared = {
			model: { live, subscribe: conversation.subscribe, items: conversation.items, earlier: () => "start" },
			session: ids.session("session"),
			conversation: ids.conversation("1"),
		} as unknown as TranscriptShared;
		const opened = () =>
			Array.from(document.querySelectorAll<HTMLElement>("[data-step][data-open]"), (step) => step.dataset.step);
		const page = await pageStandIns({}, context);
		try {
			page.render(
				<TranscriptContext value={shared}>
					<Steps spot={{ conversation: ids.conversation("1"), run: "c0" }} />
				</TranscriptContext>,
			);
			live.set({ "pi.live": { run: { taskId: 1, inputs: [], turns: 1 } } });
			flush();
			await waitFor(() => assert.deepEqual(opened(), ["c0"]));
			// c0 ends and c1 starts: c1 opens, c0 closes.
			const second = [...first, result("c0"), calling(["c1"])];
			conversation.set(second);
			await waitFor(() => assert.deepEqual(opened(), ["c1"]));
			// The reader opens c0: the open steps are theirs from now on.
			await page.user.click(page.screen.getByRole("button", { name: /c0/ }));
			await waitFor(() => assert.deepEqual(opened(), ["c0", "c1"]));
			conversation.set([...second, result("c1"), calling(["c2"])]);
			await waitFor(() => assert.equal(document.querySelectorAll("[data-step]").length, 3));
			assert.deepEqual(opened(), ["c0", "c1"]);
			assert.deepEqual(page.errors, []);
		} finally {
			await page.close(context);
		}
	});

	// Page audit round 2 (transcript-b P2): after a reload the address's run is not in the newest page, and the view
	// told the reader to press a run.
	it("says a run not loaded is further back, and Load earlier loads the page before", async () => {
		id = 0;
		const { live } = liveStore();
		const conversation = items([
			{ kind: "earlier" },
			entry("pi.user", { role: "user", content: "go", timestamp: 1 }),
		]);
		let loads = 0;
		let retries = 0;
		const shared = {
			model: {
				live,
				subscribe: conversation.subscribe,
				items: conversation.items,
				earlier: () => (loads === 0 ? "more" : "failed"),
				loadEarlier: () => {
					loads++;
					conversation.set(conversation.items());
				},
				retryEarlier: () => retries++,
			},
			session: ids.session("session"),
			conversation: ids.conversation("1"),
		} as unknown as TranscriptShared;
		const page = await pageStandIns({}, context);
		try {
			page.render(
				<TranscriptContext value={shared}>
					<Steps spot={{ conversation: ids.conversation("1"), run: "old" }} />
				</TranscriptContext>,
			);
			await page.screen.findByText("This run is further back in the conversation.");
			assert.ok(!document.body.textContent?.includes("Press a run"));
			const load = page.screen.getByRole("button", { name: "Load earlier messages" });
			assert.ok(load.querySelector("svg") !== null);
			await page.user.click(load);
			const retry = await page.screen.findByRole("button", { name: "Retry" });
			assert.ok(retry.querySelector("svg") === null);
			await page.user.click(retry);
			assert.equal(loads, 1);
			assert.equal(retries, 1);
			assert.deepEqual(page.errors, []);
		} finally {
			await page.close(context);
		}
	});

	it("shows streaming calls after text with live slot output, separate from pre-text thought", async () => {
		id = 0;
		const first = [entry("pi.user", { role: "user", content: "go", timestamp: 1 })];
		const { live, flush } = liveStore();
		const conversation = items(first);
		const shared = {
			model: { live, subscribe: conversation.subscribe, items: conversation.items, earlier: () => "start" },
			session: ids.session("session"),
			conversation: ids.conversation("1"),
		} as unknown as TranscriptShared;
		live.set({
			"pi.live": {
				run: { taskId: 1, inputs: [], turns: 1 },
				generation: {
					attempt: 1,
					message: {
						role: "assistant",
						timestamp: 2000,
						content: [
							{ type: "thinking", thinking: "Stopping service first." },
							{ type: "text", text: "Stopping inferno.service briefly." },
							{
								type: "toolCall",
								id: "c_after",
								name: "bash",
								arguments: { command: "systemctl stop inferno" },
							},
						],
					},
				},
				tools: [{ callId: "c_after", name: "bash", status: "running", output: "stopping unit...\n" }],
			},
		});
		flush();
		const page = await pageStandIns({}, context);
		try {
			page.render(
				<TranscriptContext value={shared}>
					<Steps spot={{ conversation: ids.conversation("1"), run: "c_after" }} />
				</TranscriptContext>,
			);
			await waitFor(() => {
				const step = document.querySelector('[data-step="c_after"]');
				assert.ok(step !== null);
				assert.match(step.textContent ?? "", /stopping unit\.\.\./);
			});
			assert.equal(document.querySelector('[data-transcript-step="thought"]'), null);
			assert.ok(!document.body.textContent?.includes("This run isn't in this conversation."));
			// Once the round commits, the same spot transitions cleanly to the committed call step.
			conversation.set([
				...first,
				entry("pi.assistant", {
					role: "assistant",
					content: [
						{ type: "thinking", thinking: "Stopping service first." },
						{ type: "text", text: "Stopping inferno.service briefly." },
						{ type: "toolCall", id: "c_after", name: "bash", arguments: { command: "systemctl stop inferno" } },
					],
					stopReason: "toolUse",
					timestamp: 2000,
				}),
				result("c_after"),
			]);
			live.set({ "pi.live": {} });
			flush();
			await waitFor(() => {
				const step = document.querySelector('[data-step="c_after"]');
				assert.ok(step !== null);
				assert.equal(step.getAttribute("data-open"), null);
			});
			await page.user.click(page.screen.getByRole("button", { name: /systemctl stop inferno/ }));
			await waitFor(() => {
				const step = document.querySelector('[data-step="c_after"]');
				assert.ok(step !== null);
				assert.match(step.textContent ?? "", /ok/);
			});
			assert.deepEqual(page.errors, []);
		} finally {
			await page.close(context);
		}
	});

	it("keeps pre-text thought separate from streaming calls after text", async () => {
		id = 0;
		const first = [entry("pi.user", { role: "user", content: "go", timestamp: 1 })];
		const { live, flush } = liveStore();
		const conversation = items(first);
		const shared = {
			model: { live, subscribe: conversation.subscribe, items: conversation.items, earlier: () => "start" },
			session: ids.session("session"),
			conversation: ids.conversation("1"),
		} as unknown as TranscriptShared;
		live.set({
			"pi.live": {
				run: { taskId: 1, inputs: [], turns: 1 },
				generation: {
					attempt: 1,
					message: {
						role: "assistant",
						timestamp: 2000,
						content: [
							{ type: "thinking", thinking: "Stopping service first." },
							{ type: "text", text: "Stopping inferno.service briefly." },
							{
								type: "toolCall",
								id: "c_after",
								name: "bash",
								arguments: { command: "systemctl stop inferno" },
							},
						],
					},
				},
			},
		});
		flush();
		const page = await pageStandIns({}, context);
		try {
			page.render(
				<TranscriptContext value={shared}>
					<Steps spot={{ conversation: ids.conversation("1"), run: "t:2000" }} />
				</TranscriptContext>,
			);
			await waitFor(() => {
				const thought = document.querySelector('[data-transcript-step="thought"]');
				assert.ok(thought !== null);
				assert.match(thought.textContent ?? "", /Stopping service first\./);
			});
			assert.equal(document.querySelector('[data-step="c_after"]'), null);
			assert.deepEqual(page.errors, []);
		} finally {
			await page.close(context);
		}
	});

	it("renders standalone StepsTimelineView with collapsed settled steps and auto-opened running call", async () => {
		const page = await pageStandIns({}, context);
		try {
			page.render(
				<StepsTimelineView
					session={ids.session("session")}
					conversation={ids.conversation("1")}
					active={true}
					steps={[
						{ id: "p1", kind: "note", label: "Prompt", text: "Audit the vision encoder" },
						{ id: "t1", kind: "thought", text: "Inspecting vision.rs first." },
						{
							id: "c1",
							kind: "call",
							name: "read",
							args: { kind: "object", value: { path: "/repo/src/vision.rs", offset: 1, limit: 50 } },
							status: "done",
							output: "fn encode() {}",
							durationMs: 120,
						},
						{
							id: "c2",
							kind: "call",
							name: "bash",
							args: { kind: "object", value: { command: "cargo test" } },
							status: "running",
							output: "running 4 tests",
						},
					]}
				/>,
			);
			await waitFor(() => {
				assert.ok(document.querySelector("[data-transcript-steps]") !== null);
				assert.equal(document.querySelectorAll('[data-step-kind="call"]').length, 2);
			});
			// Settled read call is collapsed by default; running bash call is auto-opened while active.
			const readStep = document.querySelector('[data-step="c1"]');
			const bashStep = document.querySelector('[data-step="c2"]');
			assert.ok(readStep !== null && bashStep !== null);
			assert.equal(readStep.getAttribute("data-open"), null);
			assert.notEqual(bashStep.getAttribute("data-open"), null);
			assert.match(document.querySelector('[data-step="p1"]')?.textContent ?? "", /Prompt/);
			// Clicking the settled read call opens it to reveal its output.
			await page.user.click(page.screen.getByRole("button", { name: /^read \/repo\/src\/vision\.rs/ }));
			await waitFor(() => {
				assert.notEqual(document.querySelector('[data-step="c1"]')?.getAttribute("data-open"), null);
				assert.match(document.querySelector('[data-step="c1"]')?.textContent ?? "", /fn encode/);
			});
			assert.deepEqual(page.errors, []);
		} finally {
			await page.close(context);
		}
	});
});
