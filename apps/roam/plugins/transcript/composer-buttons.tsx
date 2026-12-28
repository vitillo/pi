// The composer's buttons from `ComposerParts` (target §18), beside Send or in the row below the field.
// On a phone at most two show; the rest go into a More menu. A press on a button keeps the focus in the field, so the
// caret stays where it was (`keepFocus` around each entry, `keepFocusOnControls` around the composer's notices, whose
// words still select; the field's own controls have Elanor's): the More menu takes no focus either.

import { Composer, IconButton } from "@earendil-works/elanor-react";
import type { MentionWhere } from "@earendil-works/pi-roam/v1/mentions";
import {
	MoreHorizIcon,
	Popover,
	useMessages,
	useNarrowViewport,
	usePopup,
	useRegistry,
} from "@earendil-works/pi-roam/v1/web";
import { type MouseEvent, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { MessageChip } from "./chips.tsx";
import styles from "./composer.module.css";
import { type ButtonPart, buttonParts } from "./composer-parts.ts";
import { type ComposerButtonProps, ComposerParts } from "./contract.web.ts";
import { messages } from "./messages.ts";

/** How many buttons of a slot a phone shows before the rest go into More. */
const PHONE_BUTTONS = 2;

/**
 * The buttons of `slot`, where the composer writes; renders inside a `Composer.Root`. A button that draws nothing here
 * (its component returns `null`, as a chip with nothing running does) takes no slot and is not counted for More: every
 * button is mounted once in a hidden probe, which reports what it drew (`MeasuredEntry`), and only the drawing ones
 * are shown.
 */
export function ComposerButtons(props: { readonly slot: ButtonPart["slot"]; readonly where: MentionWhere }) {
	const parts = useRegistry(ComposerParts);
	const narrow = useNarrowViewport();
	const actions = Composer.useActions<MessageChip>();
	const { slot, where } = props;
	const { buttons, registrars } = useMemo(() => buttonParts(parts, slot), [parts, slot]);
	const drawing = useDrawing();
	const button = useMemo<ComposerButtonProps>(
		() => ({
			where,
			insert: (value) => {
				actions.insert(typeof value === "string" ? value : [...value], { space: true });
			},
			focus: () => actions.focus({ at: "caret" }),
		}),
		[actions, where],
	);
	if (buttons.length === 0 && registrars.length === 0) return null;
	const drawn = buttons.filter(({ part }) => drawing.report.get(part) !== false);
	// The row under the frame wraps instead: it has the column's width to itself.
	const shown = narrow && slot !== "below" ? drawn.slice(0, PHONE_BUTTONS) : drawn;
	const more = drawn.slice(shown.length);
	return (
		<>
			{registrars.map(({ part, component: Registrar }) => (
				<Registrar key={part} {...button} />
			))}
			<div hidden>
				{buttons.map((entry) => (
					<MeasuredEntry key={entry.part} entry={entry} button={button} onDrawing={drawing.set} />
				))}
			</div>
			{shown.map(({ part, component: Button }) => (
				// biome-ignore lint/a11y/noStaticElementInteractions: no control of its own; it keeps a press on its button from moving the focus.
				<span className={styles.entry} key={part} onMouseDown={keepFocus}>
					<Button {...button} />
				</span>
			))}
			{more.length === 0 ? null : (
				// biome-ignore lint/a11y/noStaticElementInteractions: no control of its own; it keeps a press on More from moving the focus.
				<span className={styles.entry} onMouseDown={keepFocus}>
					<MoreButtons buttons={more} button={button} />
				</span>
			)}
		</>
	);
}

/**
 * What each button part last drew, by part name: `report` holds the parts that drew nothing (`false`); a part not in it
 * has not been measured yet and counts as drawing, so it is shown until its measurement says otherwise. `set` is stable.
 */
function useDrawing(): {
	readonly report: ReadonlyMap<string, boolean>;
	readonly set: (part: string, drew: boolean) => void;
} {
	const [report, setReport] = useState<ReadonlyMap<string, boolean>>(() => new Map());
	const set = useCallback((part: string, drew: boolean) => {
		setReport((previous) => (previous.get(part) === drew ? previous : new Map(previous).set(part, drew)));
	}, []);
	return { report, set };
}

/**
 * A button mounted in the hidden probe: it reports, before paint and again whenever its DOM changes (a chip's data
 * arriving or leaving), whether it drew anything.
 */
function MeasuredEntry(props: {
	readonly entry: ButtonPart;
	readonly button: ComposerButtonProps;
	readonly onDrawing: (part: string, drew: boolean) => void;
}) {
	const { entry, button, onDrawing } = props;
	const { part, component: Button } = entry;
	const ref = useRef<HTMLSpanElement>(null);
	useLayoutEffect(() => {
		const node = ref.current;
		if (node === null) return;
		const report = () => onDrawing(part, node.hasChildNodes());
		report();
		const observer = new MutationObserver(report);
		observer.observe(node, { childList: true, subtree: true });
		return () => observer.disconnect();
	}, [part, onDrawing]);
	return (
		<span ref={ref}>
			<Button {...button} />
		</span>
	);
}

/**
 * Keeps the focus where it is on a press inside an entry: on mouse down, which browsers also fire after a tap; not on
 * pointer down, whose cancelling suppresses the mouse events a menu's trigger opens on (Elanor's own rule). A press in
 * a text entry of a part's own (a field in its popup) keeps its default.
 */
function keepFocus(event: MouseEvent<HTMLElement>): void {
	// Mouse events target elements, never text nodes.
	const target = event.target as Element;
	if (target.closest("input, textarea, [contenteditable]") !== null) return;
	event.preventDefault();
}

/**
 * Keeps the focus where it is on a press of a control in the composer's notices (a ×, Retry, an action), as `keepFocus`
 * does in an entry; a press on their words keeps its default, so they select with the mouse.
 */
export function keepFocusOnControls(event: MouseEvent<HTMLElement>): void {
	// Mouse events target elements, never text nodes.
	if ((event.target as Element).closest("button, [role='button']") === null) return;
	event.preventDefault();
}

/** A phone's More: the buttons that don't fit, in a popover above the field that leaves the focus in the field. */
function MoreButtons(props: { readonly buttons: readonly ButtonPart[]; readonly button: ComposerButtonProps }) {
	const { t } = useMessages(messages);
	const popup = usePopup();
	return (
		<Popover.Root popup={popup}>
			<Popover.Trigger data-composer-more="" render={<IconButton aria-label={t("more")} hierarchy="tertiary" />}>
				<MoreHorizIcon />
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner side="top">
					<Popover.Popup
						className={styles.more}
						data-composer-more-popup=""
						finalFocus={false}
						initialFocus={false}
					>
						{props.buttons.map(({ part, component: Button }) => (
							// A pick closes the menu once the button acted (its click, also a key's, bubbles here after).
							// biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: no control of its own; its button is the one (Enter and Space click it).
							<div
								className={styles.moreRow}
								key={part}
								onClick={() => popup.onOpenChange(false)}
								onMouseDown={keepFocus}
							>
								<Button {...props.button} />
							</div>
						))}
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}
