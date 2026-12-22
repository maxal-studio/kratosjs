/**
 * Declarative field conditions (`when`): a small condition tree the admin client interprets
 * without running code, so `.hidden()`, `.visible()`, `.disabled()` and `.enabled()` work
 * under a Content-Security-Policy without `'unsafe-eval'` (a function condition is compiled
 * in the browser with `new Function`). The server checks the same tree when it drops the
 * values of locked fields (`src/validation/conditions.ts`).
 *
 * @example
 * ```typescript
 * TextInput.make('slug').hidden(when.operation('view'));
 * TextInput.make('amount').disabled(when.field('status').eq('approved'));
 * TextInput.make('reason').visible(when.all(when.field('status').eq('rejected'), when.recordExists()));
 * ```
 */

/** A comparison of the interpreter (the admin client's `evaluateConditionAst`). */
export type ConditionOperator =
	| 'eq'
	| 'ne'
	| 'in'
	| 'nin'
	| 'truthy'
	| 'falsy'
	| 'gt'
	| 'gte'
	| 'lt'
	| 'lte'
	| 'operation';

/** A declarative condition, as it travels to the client (`hiddenWhen`, `disabledWhen`). */
export type ConditionAst =
	| { all: ConditionAst[] }
	| { any: ConditionAst[] }
	| { not: ConditionAst }
	| { op: ConditionOperator; field?: string; value?: unknown };

/** The form operations a condition can test. */
export type ConditionOperation = 'create' | 'edit' | 'view';

const OPERATIONS: readonly ConditionOperation[] = ['create', 'edit', 'view'];
const OPERATORS: ReadonlySet<string> = new Set([
	'eq',
	'ne',
	'in',
	'nin',
	'truthy',
	'falsy',
	'gt',
	'gte',
	'lt',
	'lte',
	'operation',
]);

/** Comparisons on one field's current value (dot paths read nested values: `meta.kind`). */
export interface FieldCondition {
	eq(value: unknown): ConditionAst;
	ne(value: unknown): ConditionAst;
	in(values: unknown[]): ConditionAst;
	notIn(values: unknown[]): ConditionAst;
	/** The value is truthy (not empty, `0`, `false`, null or undefined). */
	filled(): ConditionAst;
	/** The value is falsy. */
	blank(): ConditionAst;
	gt(value: number | string): ConditionAst;
	gte(value: number | string): ConditionAst;
	lt(value: number | string): ConditionAst;
	lte(value: number | string): ConditionAst;
}

function assertList(values: unknown, name: string): unknown[] {
	if (!Array.isArray(values)) throw new Error(`[kratosjs] when.field().${name}() takes a list of values`);
	return values;
}

/** Build declarative conditions for `.hidden()`, `.visible()`, `.disabled()` and `.enabled()`. */
export const when = {
	/** A condition on a field's current value in the form. */
	field(name: string): FieldCondition {
		if (typeof name !== 'string' || name === '') {
			throw new Error('[kratosjs] when.field() needs a field name');
		}
		const compare = (op: ConditionOperator, value: unknown): ConditionAst => ({ op, field: name, value });
		return {
			eq: value => compare('eq', value),
			ne: value => compare('ne', value),
			in: values => compare('in', assertList(values, 'in')),
			notIn: values => compare('nin', assertList(values, 'notIn')),
			filled: () => ({ op: 'truthy', field: name }),
			blank: () => ({ op: 'falsy', field: name }),
			gt: value => compare('gt', value),
			gte: value => compare('gte', value),
			lt: value => compare('lt', value),
			lte: value => compare('lte', value),
		};
	},

	/** The form is in one of these operations (`'create'`, `'edit'`, `'view'`). */
	operation(...operations: ConditionOperation[]): ConditionAst {
		if (operations.length === 0 || operations.some(operation => !OPERATIONS.includes(operation))) {
			throw new Error("[kratosjs] when.operation() takes 'create', 'edit' or 'view'");
		}
		const tests = operations.map((value): ConditionAst => ({ op: 'operation', value }));
		return tests.length === 1 ? tests[0] : { any: tests };
	},

	/** The form shows a stored record (edit or view), not a new one. */
	recordExists(): ConditionAst {
		return when.operation('edit', 'view');
	},

	/** Every condition holds. */
	all(...conditions: ConditionAst[]): ConditionAst {
		return { all: conditions };
	},

	/** At least one condition holds. */
	any(...conditions: ConditionAst[]): ConditionAst {
		return { any: conditions };
	},

	/** The condition does not hold. */
	not(condition: ConditionAst): ConditionAst {
		return { not: condition };
	},
};

/** Whether a value is a declarative condition (not a boolean, function or other object). */
export function isConditionAst(value: unknown): value is ConditionAst {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const c = value as Record<string, unknown>;
	return (
		Array.isArray(c.all) ||
		Array.isArray(c.any) ||
		(typeof c.not === 'object' && c.not !== null) ||
		typeof c.op === 'string'
	);
}

/** Read a (dot-separated) field path. */
function readPath(data: Record<string, any>, path: string): unknown {
	let value: any = data;
	for (const key of path.split('.')) {
		if (value === undefined || value === null) return undefined;
		value = value[key];
	}
	return value;
}

/**
 * Evaluate a declarative condition against form values, as the admin client does
 * (`evaluateConditionAst` in kratosjs-react). An unknown operator is false.
 */
export function evaluateConditionAst(
	ast: ConditionAst,
	data: Record<string, any>,
	operation?: ConditionOperation,
): boolean {
	if ('all' in ast && Array.isArray(ast.all))
		return ast.all.every(child => evaluateConditionAst(child, data, operation));
	if ('any' in ast && Array.isArray(ast.any))
		return ast.any.some(child => evaluateConditionAst(child, data, operation));
	if ('not' in ast && ast.not) return !evaluateConditionAst(ast.not, data, operation);
	const { op, field, value } = ast as { op: string; field?: string; value?: any };
	if (!OPERATORS.has(op)) return false;
	const actual: any = op === 'operation' ? operation : field !== undefined ? readPath(data, field) : undefined;
	switch (op) {
		case 'eq':
			return actual === value;
		case 'ne':
			return actual !== value;
		case 'in':
			return Array.isArray(value) && value.includes(actual);
		case 'nin':
			return Array.isArray(value) && !value.includes(actual);
		case 'truthy':
			return Boolean(actual);
		case 'falsy':
			return !actual;
		case 'gt':
			return actual > value;
		case 'gte':
			return actual >= value;
		case 'lt':
			return actual < value;
		case 'lte':
			return actual <= value;
		case 'operation':
			return operation === value;
		default:
			return false;
	}
}
