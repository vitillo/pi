// The reading place across versions, in a browser (skipped without `PI_ROAM_BROWSER_TESTS=1` and `CHROMIUM_BIN`), the
// frame under its real sandbox and policy: a new version shows the words being read where they were, with text added
// above them, with those in view rewritten, when the widget draws itself late, and in a scrolling box of the
// widget's; a widget without text keeps its distance; a person who scrolls meanwhile is left alone.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type Reference,
	until,
} from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { BROWSER_SKIP, DESKTOP, within } from "@earendil-works/pi-roam/v1/testing";
import { closeChecked, hooksWorld } from "../../../test/hooks-world.ts";
import { BY } from "../../../test/things/kind-server.ts";
import { WidgetKind, WidgetView } from "../contract.ts";

/** Forty paragraphs, `p20` in the middle; `added` more above them, the words of those in `rewritten` others. */
const paragraphs = (added: number, rewritten: readonly number[] = []) =>
	[
		...Array.from({ length: added }, (_, n) => `<p>Added in this version, number ${n}.</p>`),
		...Array.from({ length: 40 }, (_, n) =>
			rewritten.includes(n)
				? `<p id="p${n}">Said in other words now.</p>`
				: `<p id="p${n}">Paragraph ${n} says something of its own.</p>`,
		),
	].join("");

const page = (body: string) =>
	`<!doctype html><html style="scroll-behavior:smooth"><head><style>body{font:16px sans-serif;margin:0}p{margin:0;height:80px}
header{position:sticky;top:0;background:#fff}</style></head><body>${body}</body></html>`;

const HEADER = "<header>The header, which stays in view all the time</header>";

/** A box that scrolls, not the page. */
const boxed = (added: number) =>
	page(
		`<nav>Beside the box, never scrolled</nav><div id="box" style="height:300px;overflow:auto">${paragraphs(added)}</div>`,
	);

/** Its paragraphs drawn by its script, a while after it loaded. */
const late = (added: number) =>
	page(
		`<main></main><script>setTimeout(() => { document.querySelector("main").innerHTML = ${JSON.stringify(paragraphs(added))}; }, 300);</script>`,
	);

/** Where `selector` stands, in the frame. */
const topOf = (selector: string) => `document.querySelector("${selector}").getBoundingClientRect().top`;

/** The versions written one after another: each with what is done in the one before it, and what is true in it then. */
const CASES: readonly {
	readonly name: string;
	readonly before: string;
	/** Scrolls; answers the number to find again. */
	readonly read: string;
	readonly after: string;
	readonly now: string;
}[] = [
	{
		name: "text added above",
		before: page(HEADER + paragraphs(0)),
		read: `scrollTo({ top: 1610, behavior: "instant" }); return ${topOf("#p22")};`,
		after: page(HEADER + paragraphs(5)),
		now: topOf("#p22"),
	},
	{
		name: "all the words in view rewritten",
		before: page(HEADER + paragraphs(0)),
		read: `scrollTo({ top: 1610, behavior: "instant" }); return ${topOf("#p23")};`,
		after: page(HEADER + paragraphs(3, [19, 20, 21])),
		now: topOf("#p23"),
	},
	{
		name: "drawn late",
		before: page(paragraphs(0)),
		read: `scrollTo({ top: 1610, behavior: "instant" }); return ${topOf("#p21")};`,
		after: late(4),
		now: `(document.querySelector("#p21") === null ? NaN : ${topOf("#p21")})`,
	},
	{
		name: "a scrolling box",
		before: boxed(0),
		read: `document.querySelector("#box").scrollTop = 1200; return ${topOf("#p16")};`,
		after: boxed(6),
		now: topOf("#p16"),
	},
	{
		name: "no text",
		before: page('<div style="height:4000px"></div>'),
		read: `scrollTo({ top: 900, behavior: "instant" }); return scrollY;`,
		after: page('<div style="height:5000px"></div>'),
		now: "scrollY",
	},
];

describe("the reading place in a widget, in a browser", { skip: BROWSER_SKIP }, () => {
	it("stays across versions", async (t) => {
		const w = await hooksWorld({ viewport: DESKTOP, colorScheme: "light" });
		try {
			const { host } = w.page.server;
			const widget = await host.root(async (ctx) => {
				const input = { html: CASES[0]!.before };
				const made = { name: "Long", workspace: w.team, input, by: BY };
				return (await makeThing(await ctx.get(Things, {}), WidgetKind, made, ctx)).thing;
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
					const shows = (rows: readonly { readonly version: number }[]) =>
						rows.some((row) => row.version === version);
					const rows = await until(ref.frames!, shows, within(`a frame of version ${version}`, ctx));
					const { frame } = rows.find((row) => row.version === version)!;
					const answer = await ref.run!({ frame, code }, ctx);
					assert.ok(answer.ok, JSON.stringify(answer));
					return answer.value;
				});
			let version = 1;
			const write = async (html: string) => {
				version = await on((ref, ctx) => ref.writeVersion!({ html }, ctx));
			};
			/** `expression` in the frame, once it is within two pixels of `wanted`, else its value after three seconds. */
			const settled = (expression: string, wanted: number) =>
				inFrame(
					version,
					`for (let n = 0; n < 60 && !(Math.abs(${expression} - ${wanted}) < 2); n++)
						await new Promise((done) => setTimeout(done, 50));
					return ${expression};`,
				);
			/** Scrolls by `code`, then waits until the view was told the place. */
			const read = async (code: string) =>
				(await inFrame(
					version,
					`const was = await (async () => { ${code} })();
					await new Promise((done) => setTimeout(done, 400));
					return was;`,
				)) as number;

			/** The person's hand on a page just opened, which ends what is held of the version before. */
			const letGo = () =>
				inFrame(
					version,
					`await new Promise((done) => setTimeout(done, 200)); dispatchEvent(new Event("wheel")); return null;`,
				);

			await w.probe("view", { w: w.team, t: widget, part: WidgetView });
			await w.shows('iframe[data-html-widgets-frame="1"]');
			for (const [index, { name, before, read: scroll, after, now }] of CASES.entries()) {
				await t.test(name, async () => {
					if (index > 0) await write(before);
					await letGo();
					const was = await read(scroll);
					await write(after);
					const is = (await settled(now, was)) as number;
					assert.ok(Math.abs(is - was) < 2, `at ${is}, read at ${was}`);
				});
			}
			await t.test("not against the person's own scroll", async () => {
				await write(page(paragraphs(0)));
				await letGo();
				await read(`scrollTo({ top: 1610, behavior: "instant" }); return 0;`);
				await write(page(paragraphs(2)));
				const at = await inFrame(
					version,
					`for (let n = 0; n < 60 && scrollY < 1000; n++) await new Promise((done) => setTimeout(done, 50));
					const kept = scrollY;
					dispatchEvent(new Event("wheel"));
					scrollTo({ top: 300, behavior: "instant" });
					document.body.append(document.createElement("i"));
					await new Promise((done) => setTimeout(done, 300));
					return [kept, scrollY];`,
				);
				assert.deepEqual(at, [1770, 300]);
			});
		} finally {
			await closeChecked(w);
		}
	});
});
