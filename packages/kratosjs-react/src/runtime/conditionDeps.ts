import type { Condition, ConditionAst } from './conditions';

/**
 * Static dependency analysis for field conditions, so each field watches only the
 * form values its conditions read instead of the whole form.
 *
 * Returns the field names a condition reads, or `null` when that cannot be known
 * (the caller then watches the whole form, which is always correct).
 */
export function conditionDependencies(condition: Condition | unknown): string[] | null {
	if (condition === undefined || condition === null || typeof condition === 'boolean') return [];
	if (typeof condition === 'string') return serializedDependencies(condition);
	if (typeof condition === 'object' && !Array.isArray(condition)) return astDependencies(condition as ConditionAst);
	return [];
}

function astDependencies(ast: ConditionAst): string[] | null {
	const a = ast as any;
	const children: unknown[] = Array.isArray(a.all) ? a.all : Array.isArray(a.any) ? a.any : a.not ? [a.not] : [];
	if (children.length > 0) return merge(children.map(c => conditionDependencies(c)));
	return a.op !== 'operation' && typeof a.field === 'string' ? [a.field] : [];
}

/**
 * Serialized conditions are `({ get, operation }) => …`; every value read goes through
 * `get('name')`. Only literal names are understood: any other use of `get` (a computed
 * name, `get` passed around or renamed) makes the dependencies unknown.
 */
function serializedDependencies(source: string): string[] | null {
	const literal = /\bget\s*\(\s*(['"`])([^'"`$\\]+)\1\s*\)/g;
	const names = [...source.matchAll(literal)].map(m => m[2]);
	const otherUses = source.replace(literal, '').match(/\bget\b/g) ?? [];
	// The remaining `get` tokens may only be the parameter destructuring `{ get }`.
	const destructured = /\{\s*([^}]*,\s*)?get\s*(,[^}]*)?\}/.test(source) ? 1 : 0;
	if (otherUses.length > destructured) return null;
	return names;
}

/** Union of dependency lists; `null` (unknown) wins. */
export function merge(lists: (string[] | null)[]): string[] | null {
	const out = new Set<string>();
	for (const list of lists) {
		if (list === null) return null;
		list.forEach(n => out.add(n));
	}
	return [...out];
}

/** Values the hidden/disabled conditions of a serialized field read. */
export function fieldConditionDependencies(field: Record<string, any>): string[] | null {
	return merge([
		conditionDependencies(field.hiddenWhen ?? field.hiddenFn ?? field.hidden),
		conditionDependencies(field.disabledWhen ?? field.disabledFn ?? field.disabled),
	]);
}

/**
 * Values a field's validation depends on at render time: the fields its rule
 * conditions read, plus cross-field rule targets (`same:x`, `confirmed`).
 */
export function ruleDependencies(rules: unknown[], fieldName: string): string[] | null {
	return merge(
		rules.map(entry => {
			const obj = entry && typeof entry === 'object' && 'rule' in (entry as any) ? (entry as any) : null;
			const rule = obj ? obj.rule : entry;
			const fromCondition = obj && obj.condition !== undefined ? conditionDependencies(obj.condition) : [];
			if (fromCondition === null) return null;
			if (typeof rule !== 'string') return fromCondition;
			const [name, param] = rule.split(/:(.*)/s);
			if (name === 'same' && param) return [...fromCondition, param];
			if (name === 'confirmed') return [...fromCondition, param || `${fieldName}_confirmation`];
			return fromCondition;
		}),
	);
}
