// Switching between sessions and Coordinator projects in the coding app's rail: a press, then its click, as a person's
// (`GAP` ms apart), timed in the page to the first painted transcript rows of the place opened. Three states a place
// can be in: `warm` (shown within the page's linger), `released` (the page holds nothing of it, its worker runs) and
// `stopped` (its worker stopped itself: `IDLE_MS` after the last use). The timeline is recorded in the page: when each
// contract was held, when the frame, the loading rows, the transcript's rows and the composer came, and long tasks.
// Style recalculation is most of a warm switch: a rule matching every element with a pseudo-element Chromium styles
// eagerly (`::highlight(…)`, `::selection`) shows here first.
// Run from apps/roam with CHROMIUM_BIN set, on an otherwise idle machine (SWITCH_CASES=warm,released,stopped,
// SWITCH_RUNS, SWITCH_DELAY each way in ms, SWITCH_TRACE=1 for one switch's holds and long tasks):
//   node --conditions=source --disable-warning=ExperimentalWarning bench/switching.ts

import { cp, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type SessionId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { DESKTOP } from "@earendil-works/pi-roam/v1/testing";
import { codingWorld } from "../test/coding-world.ts";
import { homeFolder } from "../test/home-folder.ts";
import { floodHeld } from "../test/page-tools.ts";
import { TranscriptProbe } from "../test/plugins/transcript-probe/contract.ts";
import { BY } from "../test/things/kind-server.ts";

const RUNS = Number(process.env.SWITCH_RUNS ?? 5);
const ENTRIES = Number(process.env.SWITCH_ENTRIES ?? 400);
/** Between a press and its click: a mouse's usual hold. */
const GAP = Number(process.env.SWITCH_GAP ?? 80);
/** The link's delay each way. */
const DELAY = Number(process.env.SWITCH_DELAY ?? 0);
/** Between the pointer's coming onto the row and its press. */
const HOVER = Number(process.env.SWITCH_HOVER ?? 150);
const CASES = (process.env.SWITCH_CASES ?? "warm,released,stopped").split(",");
const STOPPED_IDLE = 2_500;

const CRUCIBLE = fileURLToPath(new URL("../../../../plugins/", import.meta.url));
/** Crucible's plugins on this path; those that reach real machines, vaults, CLIs or providers stay out. */
const LOADED = [
	"core",
	"btw",
	"fork",
	"kanban",
	"session-title",
	"inline-images",
	"automations",
	"coordinator",
	"chief-of-staff",
	"theme",
];

/** Installs Crucible's package, listing `LOADED` alone, among the server's own plugins, as a data directory has it. */
async function installCrucible(server: { readonly userRoot: string; apply(ctx: typeof context): Promise<unknown> }) {
	const to = join(server.userRoot, "crucible");
	await cp(CRUCIBLE, to, { recursive: true, verbatimSymlinks: true, filter: (from) => basename(from) !== ".vite" });
	const manifest = JSON.parse(await readFile(join(to, "package.json"), "utf8"));
	manifest.chord.plugins = LOADED;
	await writeFile(join(to, "package.json"), JSON.stringify(manifest));
	const applied = await server.apply(context);
	if (process.env.SWITCH_TRACE === "1") console.log("applied:", JSON.stringify(applied).slice(0, 600));
}

const INSTRUMENT = `(() => {
	const D = ${DELAY};
	const KINDS = ["hello","hold","release","call","abort","bound","state","failed","result","error","gone","retry","loading","ack","closed","ping","pong","revoke","event","follow"];
	const bytes = (d) => typeof d === "string" ? new TextEncoder().encode(d) : ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(d);
	window.__log = [];
	window.__last = 0;
	const note = (what, extra) => { window.__last = performance.now(); window.__log.push({ at: performance.now(), what, extra }); };
	const send = WebSocket.prototype.send;
	WebSocket.prototype.send = function (data) {
		const b = bytes(data); const kind = KINDS[b[0] & 31];
		if (kind !== "ping" && kind !== "pong" && kind !== "ack") {
			const text = kind === "hold" ? new TextDecoder().decode(b) : "";
			note("out:" + kind, (/(?:pi|crucible)\\.[a-z-]+\\.[a-z-]+/.exec(text) ?? [""])[0]);
		}
		if (D === 0) return send.call(this, data);
		setTimeout(() => { if (this.readyState === 1) send.call(this, data); }, D);
	};
	const add = WebSocket.prototype.addEventListener;
	WebSocket.prototype.addEventListener = function (type, listener, options) {
		if (type !== "message") return add.call(this, type, listener, options);
		return add.call(this, type, (event) => {
			const run = () => {
				const b = bytes(event.data); const kind = KINDS[b[0] & 31];
				if (kind !== "ping" && kind !== "pong" && kind !== "ack") note("in:" + kind, b.length);
				listener.call(this, event);
			};
			D === 0 ? run() : setTimeout(run, D);
		}, options);
	};
	new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__log.push({ at: e.startTime, what: "long", extra: Math.round(e.duration) }); }).observe({ type: "longtask" });
	// Per frame, right after its layout and paint: what the place's screen shows.
	window.__measure = (place, session, gap, hover) => new Promise((resolve) => {
		window.__log.length = 0;
		const link = document.querySelector('[data-coding-row="' + place + '"]');
		if (link === null) throw new Error("no row " + place + " among " + [...document.querySelectorAll("[data-coding-row]")].map((r) => r.dataset.codingRow + "=" + r.textContent).join(" | "));
		const from = performance.now(); let start; const seen = {};
		const at = (name, held) => { if (held && seen[name] === undefined) seen[name] = performance.now(); };
		const look = () => {
			const root = document.querySelector('[data-coding-session="' + session + '"]');
			at("shell", place === session ? root : document.querySelector("[data-coordinator-workspace]"));
			at("frame", root);
			at("skeleton", root?.querySelector("[data-transcript-loading]"));
			at("rows", root?.querySelector("[data-transcript] [data-row-key]"));
			at("composer", root?.querySelector("[data-composer]"));
			const now = performance.now();
			if ((seen.rows !== undefined && seen.composer !== undefined && now - Math.max(seen.rows, seen.composer) > 150) || now - from > 12000) {
				resolve({ start, seen, log: window.__log.slice(), rows: root?.querySelectorAll("[data-row-key]").length, dom: document.querySelectorAll("*").length });
				return;
			}
			requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = look; c.port2.postMessage(0); });
		};
		const point = (type) => link.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, isPrimary: true, pointerType: "mouse" }));
		point("pointerover"); link.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
		setTimeout(() => {
			start = performance.now();
			point("pointerdown");
			setTimeout(() => { link.click(); look(); }, gap);
		}, hover);
	});
})();`;

type Measured = {
	readonly start: number;
	readonly seen: Record<string, number>;
	readonly log: readonly { at: number; what: string; extra: string | number }[];
	readonly rows: number;
	readonly dom: number;
};

const median = (values: readonly number[]) =>
	values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function bench(cases: readonly string[], idleMs: number): Promise<void> {
	const w = await codingWorld(
		DESKTOP,
		"light",
		"owner",
		["test/plugins/held-flood", "test/plugins/transcript-probe"],
		[],
		[],
		idleMs,
	);
	const b = w.page.browser;
	try {
		await installCrucible(w.page.server);
		await b.call("Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT });
		const seed = (session: SessionId) =>
			w.page.server.host.root(
				async (ctx) => (await ctx.get(TranscriptProbe, { session })).seed({ count: ENTRIES }, ctx),
				context,
			);
		await seed(w.deployFix);
		await seed(w.loose);
		const folder = await homeFolder(w.page.server, "coordinated");
		const project = await w.store((store, ctx) =>
			store.makeWorkspace(
				{
					kind: "crucible.coordinator.project" as never,
					workspace: w.pi,
					name: "Coordinated",
					input: { folder },
					by: BY,
				},
				ctx,
			),
		);
		await w.page.open(w.at([w.pi, project]));
		await b.wait(
			`document.querySelector("[data-coordinator-workspace] [data-coding-session] [data-composer]") !== null`,
		);
		const coordinator = await b.evaluate<SessionId>(
			`document.querySelector("[data-coordinator-workspace] [data-coding-session]").dataset.codingSession`,
		);
		await seed(coordinator);
		// Opened by its address, its project unfolds in the rail: every row pressed below is drawn.
		await w.page.open(w.at([w.pi, w.p3, w.deployFix]));
		for (const row of [w.deployFix, w.loose, project])
			await b.wait(`document.querySelector('[data-coding-row="${row}"]') !== null`);
		// One warm-up of each, so code, fonts and highlighters are loaded.
		const home = w.deployFix;
		const go = (place: WorkspaceId, session: SessionId) =>
			b.evaluate<Measured>(
				`window.__measure(${JSON.stringify(place)}, ${JSON.stringify(session)}, ${GAP}, ${HOVER})`,
			);
		for (let i = 0; i < 1; i++) {
			await go(w.loose, w.loose);
			await go(project, coordinator);
			await go(home, home);
		}
		for (const state of cases)
			for (const [name, place, session] of [
				["session", w.loose, w.loose],
				["coordinator", project, coordinator],
			] as const) {
				const all: Measured[] = [];
				for (let i = 0; i < RUNS; i++) {
					await go(home, home);
					await sleep(300);
					if (state !== "warm") {
						await floodHeld(w.page);
						await sleep(300);
					}
					if (state === "stopped") {
						const until = Date.now() + 30_000;
						const running = async () =>
							Object.entries(await w.page.server.workers(context)).find(([id]) => id === session)?.[1];
						let last = await running();
						while (Date.now() < until && last !== undefined && JSON.stringify(last).includes("running")) {
							await sleep(200);
							last = await running();
						}
						if (i === 0) console.log(`  (worker state before a stopped switch: ${JSON.stringify(last)})`);
					}
					all.push(await go(place, session));
				}
				const since = (what: string) =>
					Math.round(
						median(all.map((m) => (m.seen[what] ?? Number.NaN) - m.start).filter((x) => !Number.isNaN(x))),
					);
				const long = median(
					all.map((m) => m.log.filter((l) => l.what === "long").reduce((sum, l) => sum + Number(l.extra), 0)),
				);
				console.log(
					`${state.padEnd(9)} ${name.padEnd(12)} shell ${since("shell")}  frame ${since("frame")}  skeleton ${since("skeleton")}  rows ${since("rows")}  composer ${since("composer")}  long tasks ${long} ms  [rows min ${Math.round(Math.min(...all.map((m) => m.seen.rows! - m.start)))} max ${Math.round(Math.max(...all.map((m) => m.seen.rows! - m.start)))}]  (${all[0]!.rows} rows, ${all[0]!.dom} elements)`,
				);
				if (process.env.SWITCH_TRACE === "1") {
					const one = all[Math.floor(all.length / 2)]!;
					for (const l of one.log.filter(
						(l) => l.what === "out:hold" || l.what === "long" || l.what === "in:result",
					))
						console.log(`    ${String(Math.round(l.at - one.start)).padStart(6)} ${l.what} ${l.extra}`);
				}
			}
		if (b.errors.length > 0) console.log("page errors:", b.errors.slice(0, 5));
	} finally {
		await w.close();
	}
}

const quick = CASES.filter((state) => state !== "stopped");
if (quick.length > 0) await bench(quick, 10 * 60_000);
if (CASES.includes("stopped")) await bench(["stopped"], STOPPED_IDLE);
process.exit(0);
