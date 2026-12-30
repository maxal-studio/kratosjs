/**
 * Where a menu or popup of `anchor` is mounted: the dialog it stands in (above it, inside its focus
 * trap and visible to screen readers, which `aria-modal` limits to the dialog), else the page.
 */
export const layerRootOf = (anchor: Element | null): Element =>
	anchor?.closest('[role="dialog"], [role="alertdialog"]') ?? document.body;
