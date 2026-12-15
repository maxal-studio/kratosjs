import { describe, expect, it } from 'vitest';
import { primaryKeyWhere } from '../src';

// Plugins look users up by the token's id; KJS-04: never cast a non-numeric id.
function emWith(meta: Record<string, unknown> | undefined) {
	return { getMetadata: () => ({ find: () => meta }) } as any;
}

describe('primaryKeyWhere()', () => {
	it('converts a numeric string for a numeric primary key', () => {
		const em = emWith({ primaryKeys: ['id'], properties: { id: { runtimeType: 'number' } } });
		expect(primaryKeyWhere(em, 'User', '42')).toEqual({ id: 42 });
		expect(primaryKeyWhere(em, 'User', 42)).toEqual({ id: 42 });
	});

	it('keeps UUID and other string keys as strings', () => {
		const em = emWith({ primaryKeys: ['uuid'], properties: { uuid: { runtimeType: 'string' } } });
		const id = '0b0d1a8e-5a3c-4c1e-9a3e-2f1c7d1b9e10';
		expect(primaryKeyWhere(em, 'User', id)).toEqual({ uuid: id });
		expect(primaryKeyWhere(em, 'User', '123')).toEqual({ uuid: '123' });
	});

	it('queries MongoDB entities by their serialized id', () => {
		const em = emWith({
			primaryKeys: ['_id'],
			serializedPrimaryKey: 'id',
			properties: { _id: { runtimeType: 'ObjectId' } },
		});
		expect(primaryKeyWhere(em, 'User', '65a1b2c3d4e5f60718293a4b')).toEqual({ id: '65a1b2c3d4e5f60718293a4b' });
	});
});
