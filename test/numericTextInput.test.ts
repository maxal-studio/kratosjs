import { describe, expect, it } from 'vitest';
import { FormBuilder, TextInput } from '../src';
import { SchemaValidator } from '../src/validators/SchemaValidator';

/**
 * KJS-27: the admin client sends a number for a number input, and 4.0's type check
 * refused it ("must be a string"), so a record with a numeric order field could not be
 * saved unless the number was retyped.
 */
const schema = (input: TextInput) => FormBuilder.make().schema([input]).toJSON() as any;

describe('number inputs', () => {
	it('accept a JSON number with type("number")', () => {
		expect(() =>
			SchemaValidator.validateCreate(schema(TextInput.make('sort').type('number')), { sort: 50 }),
		).not.toThrow();
		expect(() =>
			SchemaValidator.validateCreate(schema(TextInput.make('sort').type('number')), { sort: '50' }),
		).not.toThrow();
	});

	it('accept a JSON number with numeric(), and still refuse text', () => {
		expect(() =>
			SchemaValidator.validateCreate(schema(TextInput.make('sort').numeric()), { sort: 7.5 }),
		).not.toThrow();
		expect(() =>
			SchemaValidator.validateCreate(schema(TextInput.make('sort').numeric()), { sort: 'abc' }),
		).toThrow();
	});

	it('refuse objects and arrays, and numbers in a plain text input', () => {
		expect(() =>
			SchemaValidator.validateCreate(schema(TextInput.make('sort').type('number')), { sort: { $gt: 1 } }),
		).toThrow();
		expect(() => SchemaValidator.validateCreate(schema(TextInput.make('name')), { name: 5 })).toThrow();
	});
});
