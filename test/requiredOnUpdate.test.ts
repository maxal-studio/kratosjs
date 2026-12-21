import { describe, expect, it } from 'vitest';
import { FormBuilder, TextInput, ValidationError } from '../src';
import { SchemaValidator } from '../src/validators/SchemaValidator';

/**
 * An update is partial: a required field the payload leaves out keeps its stored value. But
 * a required field the payload sends empty used to pass too (`required` was dropped for the
 * whole update), so an edit could blank a required column.
 */
const form = FormBuilder.make()
	.schema([TextInput.make('title').required(), TextInput.make('note')])
	.toJSON();

describe('required on update', () => {
	it('a required field sent empty is refused', () => {
		expect(() => SchemaValidator.validateUpdate(form, { title: '' })).toThrow(ValidationError);
		expect(() => SchemaValidator.validateUpdate(form, { title: null })).toThrow(ValidationError);
	});

	it('a required field left out of the payload is not required', () => {
		expect(SchemaValidator.validateUpdate(form, { note: 'x' })).toEqual({ note: 'x' });
	});

	it('a required field with a value passes', () => {
		expect(SchemaValidator.validateUpdate(form, { title: 'T' })).toEqual({ title: 'T' });
	});
});
