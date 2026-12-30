import { useEffect, useRef } from 'react';
import type { FieldErrors, UseFormReturn } from 'react-hook-form';

/**
 * Calls `onFailed` once for each submit that ends with field errors, the browser's or the
 * server's: a closed section or tab opens then, and what the user does afterwards is not undone.
 * @param form - `useFormContext()`: `null` in a view, where nothing is submitted
 */
export function useFailedSubmit(form: UseFormReturn<any> | null, onFailed: (errors: FieldErrors) => void): void {
	const submitCount = form?.formState.submitCount ?? 0;
	const errors = form?.formState.errors;
	const handled = useRef(submitCount);
	useEffect(() => {
		if (handled.current === submitCount) return;
		handled.current = submitCount;
		if (submitCount > 0 && errors && Object.keys(errors).length > 0) onFailed(errors);
	}, [submitCount]);
}
