// The composer parts registry's compose (`composer-parts.ts`, where `ComposerParts` composes; ERNDL-1496
// review round 1, Astra's must 10): two entries of one character whose triggers match the same text, Elanor's
// defaults filled in (`word-start`, no spaces), merge; one that matches otherwise is reported where the registry
// composes, naming both plugins, and left out, the first in plugin order keeping the character.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RegistryConflict } from "@earendil-works/pi-roam/v1";
import { buttonParts, composerParts } from "../composer-parts.ts";
import type { ComposerPart } from "../contract.web.ts";

/** A mentions entry named `part` on `trigger`. */
const entry = (part: string, trigger: Extract<ComposerPart, { slot: "suggestions" }>["trigger"]): ComposerPart => ({
	slot: "suggestions",
	part,
	trigger,
	completes: { kind: "mentions", types: "all" },
});

describe("the composer parts' triggers", () => {
	it("merge entries whose triggers match the same text, Elanor's defaults filled in", () => {
		const reported: RegistryConflict[] = [];
		const parts = composerParts(
			[
				{ plugin: "a", version: 1, value: [entry("a.at", { character: "@" })] },
				{
					plugin: "b",
					version: 1,
					value: [entry("b.at", { character: "@", position: "word-start", spaces: false })],
				},
				{ plugin: "c", version: 1, value: [entry("c.at", { character: "@", spaces: 0 })] },
			],
			(conflict) => reported.push(conflict),
		);
		assert.deepEqual([...parts.keys()], ["a.at", "b.at", "c.at"], "all three kept");
		assert.deepEqual(reported, [], "nothing reported");
	});

	it("report an entry that matches otherwise, naming both plugins, and leave it out", () => {
		const reported: RegistryConflict[] = [];
		const parts = composerParts(
			[
				{ plugin: "a", version: 1, value: [entry("a.slash", { character: "/", position: "start" })] },
				{ plugin: "b", version: 1, value: [entry("b.slash", { character: "/" })] },
			],
			(conflict) => reported.push(conflict),
		);
		assert.deepEqual([...parts.keys()], ["a.slash"]);
		assert.equal(reported.length, 1);
		assert.deepEqual(reported[0]!.plugins, ["a", "b"]);
		assert.match(reported[0]!.message, /b\.slash triggers on "\/" as a\.slash does, otherwise/);
	});
});

/** A button part of `slot` (its component draws nothing here; the selection never renders it). */
const button = (slot: "controls" | "footer" | "below", part: string, registers?: true): ComposerPart => ({
	slot,
	part,
	component: () => null,
	...(registers === undefined ? {} : { registers }),
});

/** `ComposerParts`' map of `list` by part name, as the registry composes it. */
const partsMap = (list: readonly ComposerPart[]) =>
	new Map(list.map((value) => [value.part, { value, plugin: "test" }]));

describe("the composer's button parts", () => {
	it("take the buttons of the slot asked for, in plugin order", () => {
		const parts = partsMap([button("footer", "first"), button("controls", "voice"), button("footer", "second")]);
		const found = buttonParts(parts, "footer");
		assert.deepEqual(
			found.buttons.map((item) => item.part),
			["first", "second"],
		);
		assert.deepEqual(found.registrars, []);
	});

	it("keep a registrar apart from the buttons, so it is mounted but never counted", () => {
		const parts = partsMap([button("footer", "bridge", true), button("footer", "chip")]);
		const found = buttonParts(parts, "footer");
		assert.deepEqual(
			found.buttons.map((item) => item.part),
			["chip"],
		);
		assert.deepEqual(
			found.registrars.map((item) => item.part),
			["bridge"],
		);
	});
});
