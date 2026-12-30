import { createContext, useContext, useEffect, useRef } from 'react';
import { useStableCallback } from './useStableCallback';

/** What a form tells the fields that hold more than their form value (a tag being typed, a running upload). */
export interface FormInput {
	/** How often the form was reset */
	resets: number;
	/** Input that is not in the form's values yet; undefined when there is none */
	setPending: (name: string, input: string | undefined) => void;
}

export const FormInputContext = createContext<FormInput>({ resets: 0, setPending: () => {} });

/** Input the form's value does not show yet counts as unsaved. */
export function usePendingInput(name: string, input: string | undefined): void {
	const { setPending } = useContext(FormInputContext);
	useEffect(() => {
		if (!input) return;
		setPending(name, input);
		return () => setPending(name, undefined);
	}, [name, input, setPending]);
}

/** Runs after the form was reset, also when the field's value is the same as before. */
export function useFormReset(onReset: () => void): void {
	const { resets } = useContext(FormInputContext);
	const seen = useRef(resets);
	const run = useStableCallback(onReset);
	useEffect(() => {
		if (seen.current === resets) return;
		seen.current = resets;
		run();
	}, [resets]);
}
