// Comments on a widget in a browser (skipped without `PI_ROAM_BROWSER_TESTS=1` and `CHROMIUM_BIN`), at a phone's and a
// desktop's width, the frame under its real sandbox and policy: words selected in the widget offer Comment beside them;
// Enter adds a draft and marks its words, a second one joins it, and a new version loading meanwhile keeps what is being
// written and finds the words again, saying so of those that are gone; the panel fits the view; a send refused (Team is
// no session) keeps both. A click on marked words opens their thread, one on a button of the widget's stays the
// widget's, and an agent's answer shows in the thread. What a send delivers: `comments.test.ts`. Shots in `SHOTS`
// (`html-widgets-comments-<width>`).

import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type Reference,
	until,
} from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { BROWSER_SKIP, DESKTOP, PHONE, SHOTS, within } from "@earendil-works/pi-roam/v1/testing";
import { closeChecked, type HooksWorld, hooksWorld } from "../../../test/hooks-world.ts";
import { PAINTED } from "../../../test/page-tools.ts";
import { BY } from "../../../test/things/kind-server.ts";
import { CommentsStore } from "../comment-store.ts";
import { WidgetKind, WidgetView } from "../contract.ts";

/** A page whose words span elements and lines, the same words twice, and a button. */
const page = (extra: string) => `<!doctype html><html><head><style>body{font:16px sans-serif;margin:16px}</style></head>
<body><h1>Plan</h1><p id="a">The first
  step is <b>small</b> and quick.</p><p>Later: the first step again.</p>${extra}
<button id="go" onclick="this.textContent='pressed'">Go</button><div style="height:1600px"></div><p id="end">The very end.</p></body></html>`;

describe("comments on a widget, in a browser", { skip: BROWSER_SKIP }, () => {
	for (const viewport of [DESKTOP, PHONE]) {
		const width = viewport.phone ? "phone" : "desktop";
		it(`are written on selected words, gathered and sent together (${width})`, async () => {
			const w = await hooksWorld({ viewport, colorScheme: "light" });
			try {
				await commented(w, width);
			} finally {
				await closeChecked(w);
			}
		});
	}
});

/** The case, on world `w` at `width`. */
async function commented(w: HooksWorld, width: string): Promise<void> {
	const { host } = w.page.server;
	const widget = await host.root(async (ctx) => {
		const input = { html: page('<p id="old">Drop this line.</p>') };
		return (
			await makeThing(await ctx.get(Things, {}), WidgetKind, { name: "Plan", workspace: w.team, input, by: BY }, ctx)
		).thing;
	}, context);
	type Widget = Reference<typeof WidgetKind.contract>;
	const on = <T>(fn: (ref: Widget, ctx: Ctx<PiRoamPrincipal>) => Promise<T>) =>
		host.root(
			async (ctx) => fn(await ctx.get(WidgetKind.contract, { workspace: w.team, thing: widget }), ctx),
			context,
		);
	/** Runs `code` in the frame showing `version`. */
	const inFrame = (version: number, code: string) =>
		on(async (ref, ctx) => {
			const shows = (rows: readonly { readonly version: number }[]) => rows.some((row) => row.version === version);
			const rows = await until(ref.frames!, shows, within(`a frame of version ${version}`, ctx));
			const { frame } = rows.find((row) => row.version === version)!;
			const answer = await ref.run!({ frame, code }, ctx);
			assert.ok(answer.ok, JSON.stringify(answer));
			return answer.value;
		});
	/** Selects from character `from` of the first text of `start` to `to` of the last text of `end`, as a drag would. */
	const select = (version: number, start: string, from: number, end: string, to: number) =>
		inFrame(
			version,
			`const range = document.createRange();
			range.setStart(document.querySelector("${start}").firstChild, ${from});
			range.setEnd(document.querySelector("${end}").lastChild, ${to});
			getSelection().removeAllRanges(); getSelection().addRange(range); return null;`,
		);
	/** The marked words, once the frame marks `count` of them. */
	const marked = (version: number, count: number) =>
		inFrame(
			version,
			`for (let n = 0; n < 100; n++) {
				const words = [...(CSS.highlights.get("pi-comments") ?? [])].map(String);
				if (words.length === ${count}) return words;
				await new Promise((done) => setTimeout(done, 50));
			}
			return "never ${count}: " + [...(CSS.highlights.get("pi-comments") ?? [])].map(String).join("|");`,
		);
	const { browser } = w.page;
	const text = "[data-html-widgets-comment-text]";
	const write = async (words: string) => {
		await w.shows("[data-html-widgets-comment-offer]");
		// A click goes to what is painted there: until the button is, that is the frame below it.
		await browser.evaluate(PAINTED);
		await browser.click("[data-html-widgets-comment-offer]");
		await w.shows(text);
		assert.equal(await w.gone("[data-html-widgets-comment-offer]"), true, "taken: offered no more");
		await browser.type(text, words);
	};

	await w.probe("view", { w: w.team, t: widget, part: WidgetView });
	await w.shows('iframe[data-html-widgets-frame="1"]');
	// Across a line break, an element and its neighbours.
	await select(1, "#a", 4, "#a", 4);
	await write("Which step?");
	await browser.enter();
	await w.shows('[data-html-widgets-comments="1"] [data-state="draft"]');
	assert.deepEqual(await marked(1, 1), ["first\n  step is small and"]);
	await select(1, "#old", 0, "#old", 15);
	await write("Not needed");
	await browser.enter();
	await w.shows('[data-html-widgets-comments-send="2"]');
	assert.equal(
		await w.value(`document.querySelector("[data-html-widgets-comments-send]").innerText`),
		"Send 2 comments",
	);
	assert.equal(await w.gone(text), true, "the form closes once its comment is added");
	assert.equal(
		await w.value(`(() => {
			const panel = document.querySelector("[data-html-widgets-comments]").getBoundingClientRect();
			const view = document.querySelector("[data-html-widgets-view]").getBoundingClientRect();
			return panel.right <= view.right + 1 && panel.bottom <= view.bottom + 1 && panel.height > 100;
		})()`),
		true,
		"the panel fits the view",
	);
	await mkdir(SHOTS, { recursive: true });
	await browser.screenshot(join(SHOTS, `html-widgets-comments-${width}.png`));

	// A new version while a third is being written: its words stay.
	await select(1, "#end", 0, "#end", 13);
	await write("Half written");
	await browser.screenshot(join(SHOTS, `html-widgets-comments-writing-${width}.png`));
	await on((ref, ctx) => ref.writeVersion!({ html: page("<p>Something else.</p>") }, ctx));
	await w.shows('iframe[data-html-widgets-frame="2"]');
	assert.equal(await w.value(`document.querySelector("${text}").value`), "Half written");
	assert.deepEqual(await marked(2, 1), ["first\n  step is small and"]);
	await w.shows("[data-html-widgets-comment-gone]");
	assert.equal(await w.value(`document.querySelectorAll("[data-html-widgets-comment-gone]").length`), 1);
	await browser.escape();

	// Team is no session: the send is refused, both kept.
	await browser.click("[data-html-widgets-comments-send]");
	await w.shows("[data-html-widgets-comments] > [data-error-line]");
	await w.shows('[data-html-widgets-comments-send="2"]');

	// Sent (by the store: no session here), and answered by the agents.
	const store = await host.get(CommentsStore, {}, context);
	const { items } = await store.comments.ofWidget.page({ widget }, 10, context);
	const start = items[0]!.comment;
	await store.open({ widget, comments: items.map(({ comment }) => comment) }, context);
	await on((ref, ctx) => ref.reply!({ comment: start, body: "The small one" }, ctx));
	await w.shows(`[data-html-widgets-thread="${start}"] [data-author="server"]`);
	await browser.click("[data-html-widgets-comments-close]");
	const clicked = (selector: string) =>
		inFrame(
			2,
			`scrollTo(0, 0); getSelection().removeAllRanges();
			const target = document.querySelector("${selector}");
			const { left, top } = target.getBoundingClientRect();
			target.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: left + 4, clientY: top + 4 }));
			return target.textContent;`,
		);
	assert.equal(await clicked("#go"), "pressed", "the widget's button is the widget's");
	assert.equal(await w.gone("[data-html-widgets-comments]"), true);
	await clicked("#a b");
	await w.shows(`[data-html-widgets-thread="${start}"][data-active]`);
	// Its words are looked for again from the panel: scrolled away, they come back.
	await inFrame(2, "scrollTo(0, 1500); return null;");
	await browser.evaluate(PAINTED);
	await browser.click(`[data-html-widgets-thread="${start}"] > button`);
	const back = await inFrame(
		2,
		`for (let n = 0; n < 100 && scrollY > 100; n++) await new Promise((done) => setTimeout(done, 50)); return scrollY < 100;`,
	);
	assert.equal(back, true, "scrolled back to its words");
}
