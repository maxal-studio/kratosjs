import { useEffect, useRef } from 'react';

/** The open layers (drawers, dialogs), the last opened one at the end. */
const layers: Array<{ current: () => void }> = [];

const onKeyDown = (event: KeyboardEvent) => {
	// (an input method takes Escape for itself)
	if (event.key === 'Escape' && !event.isComposing) layers[layers.length - 1]?.current();
};

/** How many layers are open. */
export const openLayers = () => layers.length;

/** Escape closes only the layer on top: a dialog above a drawer must not take the drawer with it. */
export function useEscape(active: boolean, onEscape: () => void): void {
	const handler = useRef(onEscape);
	handler.current = onEscape;

	useEffect(() => {
		if (!active) return;
		if (layers.length === 0) document.addEventListener('keydown', onKeyDown);
		layers.push(handler);
		return () => {
			layers.splice(layers.indexOf(handler), 1);
			if (layers.length === 0) document.removeEventListener('keydown', onKeyDown);
		};
	}, [active]);
}
