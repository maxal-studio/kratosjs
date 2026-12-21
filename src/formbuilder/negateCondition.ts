/**
 * The negation of a field-state predicate (`visible(fn)` → hidden, `enabled(fn)` →
 * disabled) that still works once serialized.
 *
 * Field-state functions travel as source text (`toString()`) and are recompiled in the
 * browser and on the server, so a closure over the original function cannot survive: the
 * recompiled `(get) => !condition(get)` has no `condition`. The returned function negates
 * when called in-process, and its `toString()` is a self-contained predicate that embeds
 * the original source: `(...args) => !((<source>)(...args))`.
 */
export function negateCondition<F extends (...args: any[]) => any>(condition: F): F {
	const negated = ((...args: any[]) => !condition(...args)) as unknown as F;
	const source = unwrapNamed(condition.toString().trim());
	const serialized = `(...args) => !((${source})(...args))`;
	Object.defineProperty(negated, 'toString', { value: () => serialized });
	return negated;
}

/** Unwrap the esbuild/tsx `__name(fn, "name")` helper around a function's source. */
function unwrapNamed(source: string): string {
	const named = source.match(/^__name\(\s*([\s\S]*?),\s*["'][^"']*["']\s*\)$/);
	return named ? named[1].trim() : source;
}
