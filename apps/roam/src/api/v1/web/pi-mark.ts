// The Crucible mark (`/v1/web`): the Hearth Monogram (top-down terracotta kiln C-ring with pouring spout and ember core).
// Written with `createElement`: `/v1/web` loads as plain modules (Node strips types but runs no JSX).

import { createElement } from "react";

/** The Crucible mark at `size` px; decorative (its control names it). */
export function PiMark({ size }: { readonly size: number }) {
	return createElement(
		"svg",
		{
			"aria-hidden": "true",
			fill: "none",
			height: size,
			viewBox: "0 0 24 24",
			width: size,
			xmlns: "http://www.w3.org/2000/svg",
		},
		createElement("path", {
			d: "M18.35 14.65A7.3 7.3 0 1 1 15.25 6.08",
			stroke: "#d97757",
			strokeLinecap: "round",
			strokeWidth: 2.75,
		}),
		createElement("circle", {
			cx: 11.6,
			cy: 12.4,
			fill: "currentColor",
			r: 2.65,
		}),
	);
}
