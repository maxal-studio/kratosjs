// Compiled by test/routeSchema.test.ts with tsc: the handler's req is typed from the schema.
import { z } from 'zod';
import { Panel } from '../../src';

const panel = Panel.make('types');

panel.route(
	'post',
	'/orders/:id',
	{
		auth: 'required',
		schema: {
			params: z.object({ id: z.uuid() }),
			query: z.object({ dryRun: z.coerce.boolean().default(false) }),
			body: z.object({ items: z.array(z.object({ sku: z.string(), qty: z.number().int() })) }),
			response: { 201: z.object({ id: z.string() }) },
		},
	},
	(req, reply) => {
		const id: string = req.params.id;
		const dryRun: boolean = req.query.dryRun;
		const qty: number = req.body.items[0].qty;
		// @ts-expect-error: not in the body schema
		void req.body.total;
		// @ts-expect-error: params are typed, not a string map
		void req.params.other;
		reply.status(201).json({ id: `${id}-${qty}-${dryRun}` });
	},
);

// Without a schema, req keeps the untyped shape
panel.route('get', '/plain', (req, reply) => {
	const anything: string = req.params.whatever;
	reply.json({ anything });
});
