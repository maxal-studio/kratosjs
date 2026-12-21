import type { EntityManager } from '@mikro-orm/core';
import type { AuthUser } from '../auth/types';
import type { Component } from './Component';
import type { FormBuilder } from './form/FormBuilder';
import type { SerializedComponent, SerializedForm } from './types';

/** What a per-request options function receives. */
export interface OptionsContext {
	/** The signed-in user */
	user?: AuthUser;
	/** The request's entity manager (undefined without an ORM) */
	em?: EntityManager;
}

/** Options computed per request on the server: `async ({ user, em }) => ({ value: label })`. */
export type PerRequestOptions = (
	context: OptionsContext,
) => Record<string | number, string> | Promise<Record<string | number, string>>;

/** An `async` function given to `options()` is resolved per request (never at build time). */
export function isPerRequestOptions(value: unknown): value is PerRequestOptions {
	return typeof value === 'function' && value.constructor?.name === 'AsyncFunction';
}

interface OptionsHolder {
	getName?(): string;
	hasPerRequestOptions?(): boolean;
	resolveOptions?(context: OptionsContext): Promise<Record<string | number, string>>;
}

/** The components of a form (nested ones included) whose options are resolved per request. */
function perRequestComponents(components: Component[], found = new Map<string, OptionsHolder>()) {
	for (const component of components) {
		const holder = component as unknown as OptionsHolder;
		if (holder.hasPerRequestOptions?.() && typeof holder.getName === 'function') {
			const name = holder.getName();
			if (name && !found.has(name)) found.set(name, holder);
		}
		perRequestComponents(component.getChildComponents(), found);
	}
	return found;
}

/** True when a serialized form has a select (or radio) with per-request options. */
export function hasPerRequestOptions(form: SerializedForm | undefined): boolean {
	const walk = (components: SerializedComponent[] | undefined): boolean =>
		(components ?? []).some(c => (c as any).asyncOptions === true || walk((c as any).schema));
	return walk(form?.components);
}

/**
 * A copy of `form` (the builder's serialized form, possibly reduced by a plugin hook) with
 * the per-request options of its selects filled in for this request. Returns `form`
 * itself when nothing is resolved per request.
 */
export async function resolveFormOptions(
	builder: FormBuilder | undefined,
	form: SerializedForm | undefined,
	context: OptionsContext,
): Promise<SerializedForm | undefined> {
	if (!builder || !form || !hasPerRequestOptions(form)) return form;
	const holders = perRequestComponents(builder.getComponents());
	if (holders.size === 0) return form;

	const resolved = new Map<string, Record<string | number, string>>();
	await Promise.all(
		[...holders].map(async ([name, holder]) => {
			resolved.set(name, await holder.resolveOptions!(context));
		}),
	);

	const patch = (components: SerializedComponent[] | undefined): SerializedComponent[] | undefined =>
		components?.map(component => {
			const c = component as any;
			const next: any = { ...c };
			if (c.asyncOptions === true && typeof c.name === 'string' && resolved.has(c.name)) {
				next.options = resolved.get(c.name);
			}
			if (Array.isArray(c.schema)) next.schema = patch(c.schema);
			return next;
		});

	return { ...form, components: patch(form.components) ?? [] };
}
