// The widget's frame fills the place it is shown in (`widgets.module.css`), in a browser. Its place gives it no definite
// height: a session's view (`.areaView`) has only a least one, and a hosted view's box is no flex container. A frame
// sized in per cent of either falls back to an iframe's own 150px. The boxes are the page's, with its own rules.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BROWSER_SKIP, Browser } from "@earendil-works/pi-roam/v1/testing";

const css = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

/** The rules `.name { … }` of a stylesheet. */
function rule(sheet: string, name: string): string {
	const found = sheet.match(new RegExp(`^\\.${name} \\{[^}]*\\}`, "gm"));
	assert.ok(found, `no rule .${name}`);
	return found.join("\n");
}

const splits = css("../../layout/pane-splits.module.css");
const coding = css("../../coding/coding.module.css");
const rules = [
	"* { margin: 0 } html, body { block-size: 100% }",
	css("../widgets.module.css"),
	rule(splits, "group"),
	rule(splits, "body"),
	rule(coding, "areaView"),
	rule(coding, "hosted"),
].join("\n");

const view = `<div class="view"><div class="bar" style="block-size: 30px"></div><div class="beside"><div class="stage">
	<iframe class="frame fill" srcdoc="<!doctype html>"></iframe></div></div></div>`;

/** Where a widget is shown: a session's pane, and a view hosted in the main area. */
const PLACES = {
	pane: `<section class="group" style="block-size: 100%"><div class="body"><div class="areaView">${view}</div></div></section>`,
	hosted: `<section class="group" style="block-size: 100%"><div class="hosted">${view}</div></section>`,
};

for (const [place, html] of Object.entries(PLACES))
	for (const width of [500, 633, 1280])
		test(`a widget fills its ${place}, ${width}px wide`, { skip: BROWSER_SKIP, timeout: 60_000 }, async () => {
			const browser = await Browser.start();
			try {
				await browser.size({ width, height: 800, phone: false });
				await browser.open(`data:text/html,${encodeURIComponent(`<!doctype html><style>${rules}</style>${html}`)}`);
				const { height } = await browser.box("iframe");
				assert.ok(height > 700, `the frame is ${height}px tall in a window of 800px`);
				assert.ok(height <= 800, `the frame is ${height}px tall in a window of 800px`);
			} finally {
				await browser.close();
			}
		});
