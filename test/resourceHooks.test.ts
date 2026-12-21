import { describe, expect, it, vi } from 'vitest';
import { Resource } from '../src/Resource';
import { FormBuilder, TextInput } from '../src';
import type { DataAdapter } from '../src/adapters/database/DataAdapter';
import type { HookContext, ResourceHooks } from '../src/resource/types';

/** Minimal in-memory adapter — only the methods exercised by these tests do work. */
function makeAdapter(overrides: Partial<DataAdapter> = {}): DataAdapter {
	const base: Partial<DataAdapter> = {
		create: async (data: any) => ({ id: 1, ...data }),
		findById: async (id: any) => ({ id, name: 'existing' }),
		findByIds: async (ids: any[]) => ids.map(id => ({ id })),
		update: async (id: any, data: any) => ({ id, ...data }),
		delete: async (ids: any[]) => ({ deleted: ids.map(id => ({ id })) }),
		list: async () => ({ data: [{ id: 1 }], pagination: {} as any }),
		listRelated: async () => ({ data: [{ id: 2 }], pagination: {} as any }),
		buildFiltersQuery: async () => ({}),
	};
	return { ...base, ...overrides } as unknown as DataAdapter;
}

function makeResource(hooks: ResourceHooks, adapter: DataAdapter = makeAdapter()): Resource {
	return new Resource({
		adapter,
		formSchema: undefined as any,
		tableSchema: undefined as any,
		hooks,
		resourceClass: class {} as any,
	});
}

describe('Resource hook pipeline', () => {
	it('runs onError exactly once when a before hook throws', async () => {
		const onError = vi.fn();
		const resource = makeResource({
			beforeCreate: [
				async () => {
					throw new Error('boom');
				},
			],
			onError: [async (ctx: HookContext) => onError(ctx.error?.message)],
		});

		await expect(resource.create({ name: 'x' })).rejects.toThrow('boom');
		expect(onError).toHaveBeenCalledTimes(1);
		expect(onError).toHaveBeenCalledWith('boom');
	});

	it('gives onError the same entity manager as the other hooks (KJS-29)', async () => {
		const em = { name: 'the-em' };
		const seen: unknown[] = [];
		const resource = makeResource(
			{
				beforeCreate: [
					async (ctx: HookContext) => {
						seen.push(ctx.em);
						throw new Error('boom');
					},
				],
				onError: [async (ctx: HookContext) => void seen.push(ctx.em)],
			},
			makeAdapter({ getEm: () => em } as any),
		);

		await expect(resource.create({ name: 'x' })).rejects.toThrow('boom');
		expect(seen).toEqual([em, em]);
	});

	it('runs onError exactly once when the adapter throws', async () => {
		const onError = vi.fn();
		const adapter = makeAdapter({
			create: async () => {
				throw new Error('db down');
			},
		});
		const resource = makeResource({ onError: [async () => onError()] }, adapter);

		await expect(resource.create({ name: 'x' })).rejects.toThrow('db down');
		expect(onError).toHaveBeenCalledTimes(1);
	});

	it('fires beforeAction/afterAction and returns the handler result', async () => {
		const order: string[] = [];
		const resource = makeResource({
			beforeAction: [
				async (ctx: HookContext) => {
					order.push(`before:${ctx.action?.name}`);
				},
			],
			afterAction: [
				async (ctx: HookContext) => {
					order.push(`after:${ctx.output.action?.message}`);
				},
			],
		});

		const result = await resource.runAction('publish', async () => ({ success: true, message: 'done' }), {
			records: [{ id: 7 }],
			formData: { note: 'hi' },
		});

		expect(result).toEqual({ success: true, message: 'done' });
		expect(order).toEqual(['before:publish', 'after:done']);
	});

	it('runs onError once when an action handler throws', async () => {
		const onError = vi.fn();
		const resource = makeResource({ onError: [async (ctx: HookContext) => onError(ctx.operation)] });

		await expect(
			resource.runAction(
				'explode',
				async () => {
					throw new Error('handler boom');
				},
				{ records: [] },
			),
		).rejects.toThrow('handler boom');
		expect(onError).toHaveBeenCalledTimes(1);
		expect(onError).toHaveBeenCalledWith('action');
	});

	// Gamnoid #45: a relation list also runs the related resource's list hooks
	it('listRelated runs the list hooks, then its own, with operation listRelated', async () => {
		const calls: string[] = [];
		const resource = makeResource({
			beforeList: [async (ctx: HookContext) => void calls.push(`beforeList:${ctx.operation}`)],
			beforeListRelated: [async (ctx: HookContext) => void calls.push(`beforeListRelated:${ctx.operation}`)],
			afterList: [async (ctx: HookContext) => void calls.push(`afterList:${ctx.operation}`)],
			afterListRelated: [async (ctx: HookContext) => void calls.push(`afterListRelated:${ctx.operation}`)],
		});

		await resource.listRelated({ parentId: 1, relation: {} as any });

		expect(calls).toEqual([
			'beforeList:listRelated',
			'beforeListRelated:listRelated',
			'afterList:listRelated',
			'afterListRelated:listRelated',
		]);
	});
});

describe('validation runs before the before* hooks (KJS-07)', () => {
	const formSchema = FormBuilder.make()
		.schema([TextInput.make('password').label('Password').required().min(8).max(50)])
		.toJSON();

	function makeFormResource(hooks: ResourceHooks): Resource {
		return new Resource({
			adapter: makeAdapter(),
			formSchema: formSchema as any,
			tableSchema: undefined as any,
			hooks,
			resourceClass: class {} as any,
		});
	}

	// This is the password-hashing scenario: hashing must happen AFTER validation,
	// so a length rule checks the raw input — not the longer transformed value.
	it('afterValidate may transform a field beyond a max rule (validation saw the raw value)', async () => {
		const longHash = 'x'.repeat(60); // e.g. a bcrypt hash, well over max:50
		const resource = makeFormResource({
			afterValidate: [
				async (ctx: HookContext) => {
					const data = ctx.input.data?.[0];
					if (data?.password) data.password = longHash;
				},
			],
		});

		const result = await resource.create({ password: 'secret12' });
		expect(result.data.password).toBe(longHash);
	});

	it('beforeCreate runs after validation: a transformed value is not re-validated (KJS-07)', async () => {
		const resource = makeFormResource({
			beforeCreate: [
				async (ctx: HookContext) => {
					const data = ctx.input.data?.[0];
					if (data) data.password = 'x'.repeat(60);
				},
			],
		});

		const result = await resource.create({ password: 'secret12' });
		expect(result.data.password).toBe('x'.repeat(60));
	});

	it('before* hooks may add server-side fields that are not in the form', async () => {
		const created = vi.fn(async (data: any) => ({ id: 1, ...data }));
		const updated = vi.fn(async (id: any, data: any) => ({ id, ...data }));
		const resource = new Resource({
			adapter: makeAdapter({ create: created, update: updated } as any),
			formSchema: formSchema as any,
			tableSchema: undefined as any,
			hooks: {
				beforeCreate: [async ctx => void (ctx.input.data![0].createdBy = 'u1')],
				beforeUpdate: [async ctx => void (ctx.input.data![0].updatedBy = 'u2')],
			},
			resourceClass: class {} as any,
		});

		await resource.create({ password: 'secret12', isAdmin: true });
		expect(created.mock.calls[0][0]).toEqual({ password: 'secret12', createdBy: 'u1' }); // isAdmin stripped by validation
		await resource.update(1, { password: 'secret34' });
		expect(updated.mock.calls[0][1]).toEqual({ password: 'secret34', updatedBy: 'u2' });
	});

	it('runs the hooks in the documented order', async () => {
		const order: string[] = [];
		const record = (name: string) => [async () => void order.push(name)];
		const resource = makeFormResource({
			beforeValidate: record('beforeValidate'),
			afterValidate: record('afterValidate'),
			beforeCreate: record('beforeCreate'),
			afterCreate: record('afterCreate'),
			beforeUpdate: record('beforeUpdate'),
			afterUpdate: record('afterUpdate'),
		});
		await resource.create({ password: 'secret12' });
		await resource.update(1, { password: 'secret12' });
		expect(order).toEqual([
			'beforeValidate',
			'afterValidate',
			'beforeCreate',
			'afterCreate',
			'beforeValidate',
			'afterValidate',
			'beforeUpdate',
			'afterUpdate',
		]);
	});

	it('a before hook cannot bypass validation of the submitted data', async () => {
		const beforeCreate = vi.fn();
		const resource = makeFormResource({ beforeCreate: [beforeCreate] });
		await expect(resource.create({ password: 'short' })).rejects.toThrow(/at least 8/);
		expect(beforeCreate).not.toHaveBeenCalled();
	});
});
