// The composer's hidden form field (Elanor's `<textarea>` mirroring the text for a form) kept from slowing each key.
//
// React writes a controlled textarea's text into its `defaultValue` too, which replaces the element's text node at each
// edit. A node added or removed makes Chromium restyle whatever a loose `:has()` rule may reach (`:has(…) > *`; Elanor's
// styles have some, as do the plugins'): about 40 ms a key on a page of 4,000 elements, against 0.2 ms for the text
// itself. No form resets the composer, so nothing reads that default: it is kept beside the DOM.

/** A ref for the composer's field group: its form field's `defaultValue` is kept out of the DOM. */
export function quietFormValue(group: HTMLElement | null): void {
	const field = group?.querySelector("textarea");
	if (field === null || field === undefined) return;
	let text = field.defaultValue;
	Object.defineProperty(field, "defaultValue", {
		configurable: true,
		get: () => text,
		set: (next: string) => {
			text = next;
		},
	});
}
