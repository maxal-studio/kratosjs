import { expect, it } from 'vitest';
import { FormBuilder, Repeater, SchemaValidator, TextInput, when } from '../src';

// Whatever a user does to the rows in the browser, every row keeps its own locked price. Few
// different values, so many rows look alike; a fixed seed, so a failure can be repeated.
it('random edits, moves, deletes and new rows keep the locked values', () => {
	let seed = 42;
	const random = () => {
		seed = (seed * 1103515245 + 12345) % 2147483648;
		return seed / 2147483648;
	};
	const pick = <T>(values: T[]): T => values[Math.floor(random() * values.length)];
	const schema = FormBuilder.make()
		.schema([
			Repeater.make('items').schema([
				TextInput.make('name'),
				TextInput.make('kind'),
				TextInput.make('reason').hidden(when.field('kind').ne('refund')),
				TextInput.make('price').disabled(),
			]),
		])
		.toJSON();

	for (let round = 0; round < 3000; round++) {
		const stored = Array.from({ length: 1 + Math.floor(random() * 6) }, () => ({
			name: pick(['a', 'b', 'c']),
			kind: pick(['sale', 'refund', '']),
			...(random() < 0.5 ? { reason: pick(['r', 's']) } : {}),
			price: pick(['1', '2', '3']),
		}));
		const rows: Record<string, string>[] = stored.map(row => ({ ...row }));
		for (const row of rows) {
			if (random() < 0.4) row.name = pick(['a', 'x', 'y']);
			if (random() < 0.4) row.kind = pick(['sale', 'refund']);
			if (row.kind === 'refund' && random() < 0.4) row.reason = 'new';
		}
		if (random() < 0.5) rows.splice(Math.floor(random() * rows.length), 1);
		if (random() < 0.5) rows.reverse();
		if (random() < 0.4) rows.splice(Math.floor(random() * (rows.length + 1)), 0, { name: 'n', kind: 'sale' });

		const saved = SchemaValidator.validateUpdate(schema, { items: rows }, { items: stored }).items;
		const seen = (row: any) => [row.name, row.kind, row.price, row.kind === 'refund' ? row.reason : undefined];
		expect(saved.map(seen), JSON.stringify({ stored, rows })).toEqual(rows.map(seen));
	}
});
