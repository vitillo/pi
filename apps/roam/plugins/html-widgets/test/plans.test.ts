// The plans of the HTML widgets store's named queries (testing.md rule 6), as SQLite runs them: `versions.ofWidget` (its
// first page and the page after a bookmark), `versions.one` and `errors.ofWidget` read the key, `comments.ofWidget` its index; none sorts in a
// temporary B-tree.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import {
	BACKGROUND_CONTEXT as context,
	createHost,
	openStore,
	type PiRoamPrincipal,
	Server,
	type Source,
	sqliteBackend,
} from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { ids, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { assertPlans, first, pages, recorded } from "../../../test/things/plans.ts";
import { RUNTIME, THINGS } from "../../../test/things/world.ts";
import { CommentsStore } from "../comment-store.ts";
import { WidgetKind } from "../contract.ts";
import widgetsServer from "../server.ts";
import { WidgetsStore } from "../store.ts";

describe("the plans of the HTML widgets store's queries", () => {
	it("read the key, and never sort", async () => {
		const recording = recorded(/widgets\.(comment-)?store:/);
		const store = await openStore(sqliteBackend(new NodeSqliteDatabase(recording.database)), context);
		const host = createHost<PiRoamPrincipal>({
			address: Server(),
			principal: { kind: "server" },
			store,
			onError: (e) => assert.fail(e.kind),
		});
		try {
			await host.load([THINGS, RUNTIME, { name: "pi.html-widgets", facet: widgetsServer }], context);
			const { pi } = await thingsStore(host, context);
			const by: Source = { kind: "plugin", plugin: ids.plugin("test.maker") };
			const { thing: widget } = await makeThing(
				await host.get(Things, {}, context),
				WidgetKind,
				{ name: "p", workspace: pi, input: { html: "<p>a</p>" }, by },
				context,
			);
			const widgetsStore = await host.get(WidgetsStore, {}, context);
			await widgetsStore.write({ widget, html: "<p>b</p>" }, context);
			await widgetsStore.report(
				{
					widget,
					version: 2,
					errors: [{ kind: "console", text: "e" }],
					by: { kind: "server" },
					name: "",
					writes: false,
				},
				context,
			);
			const commentsStore = await host.get(CommentsStore, {}, context);
			for (const body of ["Hm", "And"])
				await commentsStore.start(
					{
						widget,
						anchor: null,
						version: 2,
						body,
						author: { kind: "server" },
						authorName: "",
						state: "open",
					},
					context,
				);
			await assertPlans(recording, [
				["versions.ofWidget", pages(widgetsStore.versions.ofWidget, { widget }), undefined],
				["versions.one", first(widgetsStore.versions.one, { widget, version: 2 }), undefined],
				[
					"comments.ofWidget",
					pages(commentsStore.comments.ofWidget, { widget }),
					"pi.html-widgets.comment-store:pi.html-widgets.comments:by_time",
				],
				["errors.ofWidget", first(widgetsStore.errors.ofWidget, { widget }), undefined],
			]);
		} finally {
			await host.close(context);
			await store.close(context);
		}
	});
});
