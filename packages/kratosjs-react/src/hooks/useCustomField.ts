import { useEffect, useMemo } from 'react';
import { useFormContext } from 'react-hook-form';
import type { RHFValidationRules } from '../types';
import { useStableCallback } from './useStableCallback';

/**
 * Registers a field that is not an input (an upload, an editor): its rules count while it is
 * shown, and a failed submit can `focus` it.
 */
export function useCustomField(name: string, rules: RHFValidationRules, focus: () => void): void {
	const { register } = useFormContext();
	const latestFocus = useStableCallback(focus);
	// One per name: react-hook-form keeps the field's value on it
	const handle = useMemo(() => ({ focus: latestFocus }), [name, latestFocus]);
	useEffect(() => {
		const { ref } = register(name, rules);
		ref(handle);
		return () => ref(null);
	}, [register, name, rules, handle]);
}
