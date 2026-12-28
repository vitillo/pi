// Elanor's text reveal paints its unseen text with highlights styled for every element (`::highlight(elanor-reveal-…)`,
// seven rules), and Chromium computes a style of its own for each highlight an element matches: every element drawn
// cost several styles more, most of a conversation's switch. `TextReveal.Root` marks itself `data-revealing` exactly
// while it has ranges in those highlights, all within it, so its rules need only match there.

/** A reveal's own rules, as Elanor's stylesheet has them: no element named. */
const REVEAL_RULE = /^(?:\*)?::highlight\(elanor-reveal-[\w-]+\)$/;

/** Where a reveal has ranges: its root and what is inside; no more specific than the rule was. */
const REVEALING = ":where([data-revealing], [data-revealing] *)";

/** The part of a stylesheet or a grouping rule (`@layer`, `@media`) this reads and writes. */
type Rules = Pick<CSSStyleSheet, "cssRules" | "insertRule" | "deleteRule">;

/** Narrows the reveal's highlight rules in `sheets` to the text being revealed, in place; those narrowed stay. */
export function scopeRevealHighlights(sheets: Iterable<CSSStyleSheet>): void {
	for (const sheet of sheets) {
		// Another origin's stylesheet lets no script read it, and is not Elanor's.
		if (sheet.href !== null && new URL(sheet.href, location.href).origin !== location.origin) continue;
		scopeIn(sheet);
	}
}

function scopeIn(rules: Rules): void {
	// From the end: a rule replaced keeps its place.
	for (let index = rules.cssRules.length - 1; index >= 0; index--) {
		const rule = rules.cssRules[index]!;
		if (rule instanceof CSSStyleRule) {
			if (!REVEAL_RULE.test(rule.selectorText)) continue;
			const scoped = `${REVEALING}${rule.selectorText.replace(/^\*/, "")} { ${rule.style.cssText} }`;
			rules.deleteRule(index);
			rules.insertRule(scoped, index);
		} else if (rule instanceof CSSGroupingRule) scopeIn(rule);
	}
}
