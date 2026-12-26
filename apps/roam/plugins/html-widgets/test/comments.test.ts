// The comments on a widget (`comment-store.ts`, `WidgetKind.comment` and its fellows, `sends.ts`) on a test server with a
// real session: a person's drafts are theirs alone until sent; one send carries them all to the session's agent as that
// person's one message, each with its id, its quote and what it says, escaped, and opens them; nothing left to send is
// refused, and a widget in no session keeps its drafts; a draft is edited and removed by its author, a sent comment by
// nobody; a reply joins its thread, a resolved thread opens again by an agent's reply or a sent one, never by a draft;
// all of it goes with the widget. The comments' module the view posts is a fresh build.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, describe, it } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	idOf,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	sessionOf,
	ThingsList,
	until,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { drawnInput } from "@earendil-works/pi-roam/v1/harness";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	owner as machineOwner,
	type PagePerson,
	person,
	refused,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView, EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { eventually } from "../../../test/until.ts";
import { commentBridgeModule } from "../build-state-bridge.ts";
import { CommentsStore } from "../comment-store.ts";
import { type CommentAnchor, WidgetComments, type WidgetCommentsData, type WidgetId, WidgetKind } from "../contract.ts";

let t: TestServer;
let anna: PagePerson;
let leo: PagePerson;
let pi: WorkspaceId;
let place: WorkspaceId;
let session: SessionId;

before(async () => {
	t = await testServer({ plugins: [TEST_MODEL_PROVIDER] }, context);
	anna = await machineOwner(t, context);
	pi = (await thingsStore(t.host, context)).pi;
	const provider = await testModelProvider(t, { workspace: pi, by: anna, script: ["Seen."], name: "Main" }, context);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	const by = { kind: "person", person: anna.person } as const;
	place = await t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		return (await makeWorkspace(things, SessionWorkspace, { workspace: pi, name: "Plan", input: { model }, by }, ctx))
			.workspace;
	}, context);
	session = sessionOf(place);
	leo = await person(t, { name: "Leo", in: [place], role: "viewer" }, context);
});

after(() => t?.close(context));

type Widget = Reference<typeof WidgetKind.contract>;

/** A widget made by Anna at `workspace`, the session by default. */
async function widgetAt(workspace = place): Promise<WidgetId> {
	const by = { kind: "person", person: anna.person } as const;
	return t.host.root(async (ctx) => {
		const input = { html: "<h1>Plan</h1><p>Ship first</p>" };
		return (await makeThing(await ctx.get(Things, {}), WidgetKind, { workspace, name: "Plan", input, by }, ctx))
			.thing;
	}, context);
}

/** Runs `fn` on `widget` at `workspace` as `who`, over a link signed in as them. */
async function as<T>(
	who: PagePerson,
	widget: WidgetId,
	fn: (ref: Widget, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
	workspace = place,
): Promise<T> {
	return (await t.client(who, context)).root(
		async (ctx) => fn(await ctx.get(WidgetKind.contract, { workspace, thing: widget }), ctx),
		context,
	);
}

/** Runs `fn` on `widget` as the session's agents. */
const asAgents = <T>(widget: WidgetId, fn: (ref: Widget, ctx: Ctx<PiRoamPrincipal>) => Promise<T>) =>
	t.host.root(
		async (ctx) => fn(await ctx.get(WidgetKind.contract, { workspace: place, thing: widget }), ctx),
		context,
		{ principal: { kind: "worker", session } },
	);

/** `widget`'s comments as `ref` shows them once `count` are there: what each says, and its state. */
async function shown(ref: Widget, count: number, ctx: Ctx<PiRoamPrincipal>): Promise<string[]> {
	const rows = await until(ref.comments!, (all) => all.length === count, within(`${count} comments`, ctx));
	return rows.map(({ body, state }) => `${body}: ${state}`);
}

/** The words "Ship first". */
const SHIP: CommentAnchor = { quote: 'Ship "first" <b>', before: "Plan ", after: "", heading: "Plan" };

/** The sent comments on `widget` in the session's main conversation, once `count` sends are there. */
async function sentOn(widget: WidgetId, count: number): Promise<readonly EntryRecord[]> {
	return (await t.client(anna, context)).root(async (ctx) => {
		const things = await ctx.get(ThingsList, { workspace: place, kind: AgentKind.name, from: "" });
		const [row] = (await until(things.list, (list) => list.rows.length > 0, within("the agent's row", ctx))).rows;
		const agent = await ctx.get(AgentKind.contract, { workspace: place, thing: idOf(AgentKind, row!)! });
		const main = (await until(agent.main, (key) => key !== null, within("the main conversation", ctx)))!;
		const read = withTicks(await ctx.get(AgentConversation, { session, conversation: main }), "read")!;
		// The feed's view is Durable's shape, sent as `unknown()`: typed here as Durable's.
		const on = (view: unknown) =>
			(((view as ConversationView | null)?.entries ?? []) as readonly EntryRecord[]).filter(
				(entry) =>
					entry.kind === WidgetComments.kind &&
					(drawnInput(entry)?.data as WidgetCommentsData | undefined)?.widget === widget,
			);
		return on(await until(read.view, (view) => on(view).length >= count, within(`${count} sends`, ctx)));
	}, context);
}

describe("a person's comments on a widget", () => {
	it("are theirs alone as drafts; one send delivers them all as one message and opens them", async () => {
		const widget = await widgetAt();
		const [first, second] = await as(anna, widget, async (ref, ctx) => {
			const one = await ref.comment!({ anchor: SHIP, version: 1, body: "Why </text> this?" }, ctx);
			const two = await ref.comment!({ anchor: null, version: 1, body: "Shorter" }, ctx);
			assert.deepEqual(await shown(ref, 2, ctx), ["Why </text> this?: draft", "Shorter: draft"]);
			return [one.comment, two.comment];
		});
		await as(leo, widget, async (ref, ctx) => {
			assert.deepEqual(await shown(ref, 0, ctx), [], "another's drafts don't show");
			await refused(ref.reply!({ comment: first!, body: "?" }, ctx), "invalid", "noComment");
			await refused(ref.resolveComment!({ comment: first!, resolved: true }, ctx), "invalid", "noComment");
			await refused(ref.removeComment!({ comment: first! }, ctx), "invalid", "noComment");
		});
		await asAgents(widget, async (ref, ctx) => assert.deepEqual(await shown(ref, 0, ctx), []));
		await as(anna, widget, async (ref, ctx) => {
			assert.deepEqual(await ref.sendComments!({ requestId: "a" }, ctx), { sent: 2 });
			assert.deepEqual(await shown(ref, 2, ctx), ["Why </text> this?: open", "Shorter: open"]);
			await refused(ref.sendComments!({ requestId: "b" }, ctx), "invalid", "nothingToSend");
		});
		await as(leo, widget, async (ref, ctx) => assert.equal((await shown(ref, 2, ctx)).length, 2));
		const placed = await sentOn(widget, 1);
		assert.equal(placed.length, 1, "one message for both");
		assert.deepEqual(drawnInput(placed[0]!)?.author, { kind: "person", person: anna.person, name: anna.name });
		const [sender, text] = (placed[0]!.model?.[0] as { content: { text: string }[] }).content;
		assert.match(sender?.text ?? "", /^<sender kind="person"/);
		assert.equal(
			text?.text,
			`<widget-comments widget="${widget}" name="Plan" version="1">\n` +
				`<comment id="${first}" under="Plan">\n<quote>Ship &quot;first&quot; &lt;b&gt;</quote>\n` +
				"<text>Why &lt;/text&gt; this?</text>\n</comment>\n" +
				`<comment id="${second}">\n<text>Shorter</text>\n</comment>\n</widget-comments>`,
		);
	});

	it("are edited and removed by their author as drafts, by nobody once sent", async () => {
		const widget = await widgetAt();
		await as(anna, widget, async (ref, ctx) => {
			const { comment } = await ref.comment!({ anchor: SHIP, version: 1, body: "Typo" }, ctx);
			const other = await ref.comment!({ anchor: null, version: 1, body: "Gone" }, ctx);
			await ref.editComment!({ comment, body: "Fixed" }, ctx);
			await ref.removeComment!({ comment: other.comment }, ctx);
			assert.deepEqual(await shown(ref, 1, ctx), ["Fixed: draft"]);
			await ref.sendComments!({ requestId: "a" }, ctx);
			await refused(ref.editComment!({ comment, body: "Late" }, ctx), "invalid", "commentSent");
			await refused(ref.removeComment!({ comment }, ctx), "invalid", "commentSent");
			await asAgents(widget, (agents, inner) =>
				refused(agents.editComment!({ comment, body: "Theirs" }, inner), "forbidden", "notYours"),
			);
		});
	});

	it("stay drafts when the send is refused: a reader who may not send, a widget in no session", async () => {
		const widget = await widgetAt();
		await as(leo, widget, async (ref, ctx) => {
			await ref.comment!({ anchor: SHIP, version: 1, body: "Hm" }, ctx);
			await refused(ref.sendComments!({ requestId: "a" }, ctx), "forbidden", "mayNotSend");
			assert.deepEqual(await shown(ref, 1, ctx), ["Hm: draft"]);
		});
		const above = await widgetAt(pi);
		await as(
			anna,
			above,
			async (ref, ctx) => {
				await ref.comment!({ anchor: SHIP, version: 1, body: "Hm" }, ctx);
				await refused(ref.sendComments!({ requestId: "a" }, ctx), "invalid", "noSession");
				assert.deepEqual(await shown(ref, 1, ctx), ["Hm: draft"]);
			},
			pi,
		);
	});
});

describe("a thread", () => {
	it("holds the agent's answer at once; resolved, a sent reply opens it again and a draft doesn't", async () => {
		const widget = await widgetAt();
		await as(anna, widget, async (ref, ctx) => {
			const { comment } = await ref.comment!({ anchor: SHIP, version: 1, body: "Why?" }, ctx);
			await ref.sendComments!({ requestId: "a" }, ctx);
			const answer = await asAgents(widget, async (agents, inner) => {
				const made = await agents.reply!({ comment, body: "Because" }, inner);
				await agents.resolveComment!({ comment, resolved: true }, inner);
				return made.comment;
			});
			await until(ref.comments!, (all) => all.every(({ state }) => state === "resolved"), within("resolved", ctx));
			assert.deepEqual(await shown(ref, 2, ctx), ["Why?: resolved", "Because: resolved"]);
			// To the answer, not to the start: threads are one level deep.
			await ref.reply!({ comment: answer, body: "And?" }, ctx);
			assert.deepEqual(await shown(ref, 3, ctx), ["Why?: resolved", "Because: resolved", "And?: draft"]);
			assert.deepEqual(
				ref.comments!.value.map(({ parent }) => parent),
				["", comment, comment],
			);
			await ref.sendComments!({ requestId: "b" }, ctx);
			await until(ref.comments!, (all) => all.every(({ state }) => state === "open"), within("open again", ctx));
		});
		const [, second] = await sentOn(widget, 2);
		assert.equal((drawnInput(second!)?.data as WidgetCommentsData).comments[0]?.reply, true);
	});

	it("goes with its widget", async () => {
		const widget = await widgetAt();
		await as(anna, widget, (ref, ctx) => ref.comment!({ anchor: null, version: 1, body: "Hm" }, ctx));
		await t.host.root(async (ctx) => (await ctx.get(Things, {})).remove({ thing: widget }, ctx), context);
		const store = await t.host.get(CommentsStore, {}, context);
		await eventually(
			async () => (await store.comments.ofWidget.page({ widget }, 10, context)).items,
			(items) => items.length === 0,
		);
	});
});

describe("the comments' module the view posts", () => {
	it("is committed as a fresh build makes it", async () => {
		const committed = await readFile(new URL("../comment-bridge.generated.ts", import.meta.url), "utf8");
		assert.equal(committed, await commentBridgeModule(), "stale: run build-state-bridge.ts");
	});
});
