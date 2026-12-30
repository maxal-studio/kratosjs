import type { FieldErrors } from 'react-hook-form';
import { reachableIn } from '../hooks/useFocusTrap';
import { listFieldErrors } from './fieldErrors';

const quoted = (value: string) => `"${value.replace(/["\\]/g, '\\$&')}"`;

/** The element of a field that can be seen: its control or group (see `useFieldA11y`), or its input. */
function fieldElement(form: HTMLElement, name: string, idPrefix: string): HTMLElement | null {
	const element =
		form.querySelector<HTMLElement>(`[id=${quoted(idPrefix + name)}]`) ??
		form.querySelector<HTMLElement>(`[name=${quoted(name)}]`);
	return element?.closest('[hidden]') ? null : element;
}

/** Focus a field, or scroll to it when nothing in it takes the focus. */
function focusElement(element: HTMLElement): void {
	element.focus();
	if (document.activeElement === element) return;
	// A hidden input stands for the control next to it
	const isHiddenInput = element instanceof HTMLInputElement && element.type === 'hidden';
	const area = (isHiddenInput && element.parentElement) || element;
	const control = reachableIn(area)[0];
	if (control) control.focus();
	else area.scrollIntoView?.({ block: 'center' });
}

/** Focus the first of these fields that is shown. */
export function focusField(form: HTMLElement, names: string[], idPrefix = ''): boolean {
	const first = names
		.map(name => fieldElement(form, name, idPrefix))
		.filter((element): element is HTMLElement => element !== null)
		.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))[0];
	if (first) focusElement(first);
	return first !== undefined;
}

/** Focus the first field with an error. */
export function focusFirstError(form: HTMLElement, errors: FieldErrors, idPrefix = ''): void {
	const list = listFieldErrors(errors);
	const names = list.map(({ name }) => name);
	if (focusField(form, names, idPrefix)) return;
	// A plugin's field that only says how to focus it
	const refs = list.map(({ error }) => error.ref as { focus?: () => void } | undefined);
	refs.find(ref => typeof ref?.focus === 'function')?.focus?.();
}
