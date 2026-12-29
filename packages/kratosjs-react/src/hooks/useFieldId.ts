import { createContext, useContext } from 'react';

/**
 * Put before the ids of a form's inputs. A form shown above another one needs its own: both can
 * have a field of the same name, and a label would reach the input of the form below.
 */
export const FieldIdPrefixContext = createContext('');

/** The DOM id of a field's input. */
export const useFieldId = (name: string | undefined): string | undefined => {
	const prefix = useContext(FieldIdPrefixContext);
	return prefix && name !== undefined ? prefix + name : name;
};
