import { parseDuration } from '../auth/duration.js';
import type { FreshAuthOptions } from '../auth/freshAuth.js';
import type { ResourceClass } from '../BaseResource.js';
import type { FormBuilder } from '../formbuilder/form/FormBuilder.js';

/** Shown for a value when a mask has nothing better (and by `mask.all()`). */
export const MASK = '••••••';

/** What every mask contains, and no value a client may save: the sign that a string is a mask. */
export const MASK_MARK = '••';

/** How often one user may reveal one field of one resource, in one window. */
export interface RevealLimit {
	max: number;
	windowSeconds: number;
}

/** Let users with the `reveal:<field>` permission look at the value for a short time. */
export interface RevealOptions {
	/** How long the admin page shows the value: `'5s'` to `'10m'`. Default `'60s'`. */
	ttl?: string | number;
	/** Ask the user to confirm who they are when their last confirmation is older. Default: no. */
	freshAuth?: boolean | FreshAuthOptions;
	/**
	 * Reveals per user, resource and field; all windows apply. Default: 30 in 10 minutes and
	 * 200 a day. `false`: no limit.
	 */
	limit?: RevealLimit | RevealLimit[] | false;
	/**
	 * Ask for something first, such as a reason or a ticket number: the eye button opens this
	 * form, the server validates it and the `onReveal` hook gets it as `event.formData`. Give a
	 * function to build it per request (labels made with `t()`).
	 */
	form?: FormBuilder | (() => FormBuilder);
}

export interface MaskOptions {
	/** Whether the value can be revealed. Default: no. */
	reveal?: boolean | RevealOptions;
	/**
	 * `'exact'`: a searchable column of this field is found by its whole value (never by a part
	 * of it, which would let a user guess the value piece by piece). Default: not searched.
	 */
	search?: 'exact';
}

/** A resolved `reveal` configuration. */
export interface ResolvedReveal {
	ttlSeconds: number;
	freshAuth?: FreshAuthOptions;
	limits: RevealLimit[];
	/** Builds the form to fill in first; undefined: none. */
	form?: () => FormBuilder;
}

const DEFAULT_LIMITS: RevealLimit[] = [
	{ max: 30, windowSeconds: 600 },
	{ max: 200, windowSeconds: 86_400 },
];

function resolveReveal(reveal: boolean | RevealOptions | undefined): ResolvedReveal | undefined {
	if (!reveal) return undefined;
	const options = reveal === true ? {} : reveal;
	const ttlSeconds = parseDuration(options.ttl ?? '60s');
	if (ttlSeconds < 5 || ttlSeconds > 600) {
		throw new Error(`[kratosjs] mask reveal: ttl must be between '5s' and '10m', not "${options.ttl}".`);
	}
	const limits =
		options.limit === false
			? []
			: options.limit === undefined
				? DEFAULT_LIMITS
				: Array.isArray(options.limit)
					? options.limit
					: [options.limit];
	for (const limit of limits) {
		if (!Number.isInteger(limit?.max) || limit.max < 1 || !(limit.windowSeconds > 0)) {
			throw new Error('[kratosjs] mask reveal: a limit needs a positive max and windowSeconds.');
		}
	}
	const { freshAuth, form } = options;
	return {
		ttlSeconds,
		...(freshAuth ? { freshAuth: freshAuth === true ? {} : freshAuth } : {}),
		limits,
		...(form ? { form: typeof form === 'function' ? form : () => form } : {}),
	};
}

/**
 * How a field is masked (`static maskedFields = { email: mask.email() }`). Every answer of the
 * panel carries the mask instead of the value.
 */
export class FieldMask {
	/** The reveal configuration; undefined: the value is never revealed. */
	readonly reveal?: ResolvedReveal;
	/** Whether a searchable column of the field matches its whole value. */
	readonly search?: 'exact';

	constructor(
		/** Names the mask, to tell whether two resources mask a property the same way. */
		private readonly kind: string,
		private readonly fn: (value: string) => string,
		options: MaskOptions = {},
	) {
		if (options.search !== undefined && options.search !== 'exact') {
			throw new Error("[kratosjs] mask: search can only be 'exact'.");
		}
		this.reveal = resolveReveal(options.reveal);
		this.search = options.search;
	}

	/**
	 * The mask of a value. An empty value (`null`, `undefined`, `''`) stays as it is. A mask
	 * function that throws, gives the value back or gives something without `••` falls back to
	 * `••••••`: a broken function must not show the value.
	 */
	apply(value: unknown): unknown {
		if (value === null || value === undefined || value === '') return value;
		const text = value instanceof Date ? value.toISOString() : String(value);
		let masked: unknown;
		try {
			masked = this.fn(text);
		} catch {
			return MASK;
		}
		if (typeof masked !== 'string' || !masked.includes(MASK_MARK) || masked.includes(text)) return MASK;
		return masked;
	}

	/** Whether `other` shows a value the same way. */
	sameAs(other: FieldMask): boolean {
		return this.kind === other.kind && (this.kind !== 'using' || this.fn === other.fn);
	}
}

/**
 * Masks for a resource's `static maskedFields`. All give a fixed number of dots, so a mask
 * does not tell how long the value is.
 *
 * ```ts
 * static maskedFields = {
 *   email: mask.email({ reveal: true }), // j••••••@example.com
 *   iban: mask.last(4), // ••••••1234
 *   phone: mask.all(), // ••••••
 *   taxId: mask.using(value => `${value.slice(0, 2)}••••`),
 * };
 * ```
 */
export const mask = {
	/** The first character and the domain: `j••••••@example.com`. */
	email: (options?: MaskOptions) =>
		new FieldMask(
			'email',
			value => {
				const at = value.lastIndexOf('@');
				// One character before the @ would be the whole name
				if (at < 1) return MASK;
				// More than one address in the text: what follows the last @ is not just a domain
				if (!/^@[^\s@,;:()<>"]+$/.test(value.slice(at))) return MASK;
				return `${at > 1 ? [...value][0] : ''}${MASK}${value.slice(at)}`;
			},
			options,
		),
	/** The last `count` characters (at most 8), never more than a third of the value: `••••••1234`. */
	last: (count: number, options?: MaskOptions) => {
		if (!Number.isInteger(count) || count < 1 || count > 8) {
			throw new Error('[kratosjs] mask.last(count) takes a whole number from 1 to 8.');
		}
		return new FieldMask(
			`last:${count}`,
			value => {
				const characters = [...value];
				return characters.length >= count * 3 ? `${MASK}${characters.slice(-count).join('')}` : MASK;
			},
			options,
		);
	},
	/** Nothing of the value: `••••••`. */
	all: (options?: MaskOptions) => new FieldMask('all', () => MASK, options),
	/** Your own mask. The result must contain `••`, else `••••••` is shown. */
	using: (fn: (value: string) => string, options?: MaskOptions) => new FieldMask('using', fn, options),
	/**
	 * A record (or records) of a resource with its masked fields replaced, as a copy: for what
	 * you send yourself (a widget, an action's file, a page, a job's mail).
	 */
	apply: <T>(resource: ResourceClass, records: T): T => {
		const panel = resource.getPanel();
		const registered = panel?.getResource(resource.getSlug());
		if (!registered) throw new Error('[kratosjs] mask.apply needs a resource registered on a panel.');
		return Array.isArray(records)
			? (panel.masking.rows(registered, records) as T)
			: panel.masking.row(registered, records);
	},
};

/** `static maskedFields`: a mask per property; `false` opts out of another resource's mask. */
export type MaskedFields = Record<string, FieldMask | false>;

/** Whether a string looks like a mask. */
export const looksMasked = (value: unknown): value is string => typeof value === 'string' && value.includes(MASK_MARK);
