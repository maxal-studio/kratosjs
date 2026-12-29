import { SerializedForm, SerializedComponent } from '../formbuilder/types';
import { getChildComponents, collectFieldNames, isArrayScope } from '../utils/formSchemaTraversal';
import { MASK } from '../resource/mask';
import { ValidationError } from '../resource/types';
import { ValidationEngine } from '../validation/ValidationEngine';
import { resolveValidationCondition, evaluateFieldState } from '../validation/conditions';
import { formatValidationMessage } from '../validation/messages';

/** Dots for every value that is not empty. */
function maskAll(values: Record<string, any>): Record<string, any> {
	return Object.fromEntries(
		Object.entries(values).map(([name, value]) => [name, value === null || value === '' ? value : MASK]),
	);
}

/** A Repeater row: a plain object (not an array, not null). */
function isPlainRow(row: unknown): row is Record<string, any> {
	return typeof row === 'object' && row !== null && !Array.isArray(row);
}

type FormOperation = 'create' | 'edit' | 'view';

interface RuleOptions {
	enforceRequired: boolean;
	operation: FormOperation;
	/** What conditions read: the stored record under the submitted values. Default: the submitted values. */
	conditions?: Record<string, any>;
	/** What cross-field rules (`same`) read besides the submitted values. */
	compared?: Record<string, any>;
	/** The state of the section, group or tab around the field. */
	parent?: FieldState;
	/** On update, the stored record: the row counts of a Repeater are compared with it. */
	existing?: Record<string, any>;
}

interface FieldState {
	hidden: boolean;
	/** Hidden, disabled or read-only. */
	locked: boolean;
}

/** What decides the locks of one value scope: the form, or one row of a Repeater. */
interface LockScope {
	operation: 'create' | 'edit';
	/** The stored record or row. */
	existing?: Record<string, any>;
	/** Values the server sets itself; they win over the submitted ones. */
	assigned?: Record<string, any>;
	/** Of a row: what its conditions read of the form around it. */
	outer?: Record<string, any>;
}

/** Whether the form hides the field, and whether it lets the user set it. */
function fieldState(
	component: SerializedComponent,
	ctx: { data: Record<string, any>; operation: FormOperation },
	parent?: FieldState,
): FieldState {
	const c = component as any;
	const hidden = parent?.hidden || evaluateFieldState(c.hiddenWhen ?? c.hiddenFn ?? c.hidden, ctx);
	const locked =
		hidden ||
		parent?.locked ||
		evaluateFieldState(c.disabledWhen ?? c.disabledFn ?? c.disabled, ctx) ||
		evaluateFieldState(c.readOnlyFn ?? c.readOnly, ctx);
	return { hidden, locked };
}

/** The names of the fields in one value scope (not those inside a Repeater's rows). */
function fieldNames(components: SerializedComponent[]): string[] {
	const names: string[] = [];
	for (const component of components) collectFieldNames(component, names);
	return names;
}

/** What a condition in a row reads: the row's own fields, and the form around it for other names. */
function rowScope(components: SerializedComponent[], outer: Record<string, any>, row: Record<string, any>) {
	return { ...outer, ...Object.fromEntries(fieldNames(components).map(name => [name, row[name]])) };
}

/**
 * What is known of a submitted Repeater row once its locks are settled, by the row object: the
 * stored row it is, and the names of the fields that were given their stored value back. Those
 * are not checked: the user did not send them, and a stored value may have another type (a Date).
 */
const settledRows = new WeakMap<object, { stored?: Record<string, any>; kept: Set<string> }>();

const isKept = (row: object, name: string) => settledRows.get(row)?.kept.has(name) === true;

/** A copy to compare: without empty values, dates as text, `5.00` as `5`. */
function canonical(value: unknown): unknown {
	if (value === undefined || value === null || value === '' || value === false) return undefined;
	if (value instanceof Date) return value.toISOString();
	if (Array.isArray(value)) return value.length === 0 ? undefined : value.map(item => canonical(item) ?? null);
	if (typeof value === 'object') {
		const entries = Object.entries(value).map(([key, item]) => [key, canonical(item)] as const);
		const filled = entries.filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
		return filled.length === 0 ? undefined : Object.fromEntries(filled);
	}
	const text = String(value);
	return /^-?\d+\.\d+$/.test(text) ? text.replace(/\.?0+$/, '') : text;
}

/** A value to compare a stored and a submitted one with: `5` and `'5'` are the same; `''` is empty. */
function comparable(value: unknown): string {
	const plain = canonical(value);
	return plain === undefined ? '' : typeof plain === 'string' ? plain : JSON.stringify(plain);
}

const hasLock = (component: SerializedComponent) => {
	const c = component as any;
	return [c.hiddenWhen ?? c.hiddenFn ?? c.hidden, c.disabledWhen ?? c.disabledFn ?? c.disabled]
		.concat(c.readOnlyFn ?? c.readOnly)
		.some(condition => condition !== undefined && condition !== false);
};

/** Whether it matters which stored row a submitted one is: something in it can be locked or limited. */
function needsStoredRow(fields: SerializedComponent[]): boolean {
	return fields.some(field => {
		const { addable, deletable, minItems, maxItems } = field as any;
		const limited =
			isArrayScope(field) &&
			(addable === false || deletable === false || minItems !== undefined || maxItems !== undefined);
		return hasLock(field) || limited || needsStoredRow(getChildComponents(field));
	});
}

/** How many stored rows with the same locked values a submitted row is compared with. */
const MAX_CANDIDATES = 50;

/**
 * Build a structured type-mismatch ValidationError carrying the i18n `messageKey`
 * + `params` (so the client can localize it) plus a rendered English `message`.
 */
function typeError(component: SerializedComponent, messageKey: string): ValidationError {
	const label = ((component.label as string) || component.name) ?? '';
	return new ValidationError({
		message: formatValidationMessage(messageKey, { label }),
		field: component.name,
		rule: 'type',
		messageKey,
		params: { label },
	});
}

/** The top-level components of a form. */
function components(schema: SerializedForm): SerializedComponent[] {
	return (schema.components || []) as SerializedComponent[];
}

/** A pure layout container (inherits parent value scope, holds no value of its own). */
function isLayout(component: SerializedComponent): boolean {
	return (component as any).isLayout === true;
}

/**
 * Validates data against form schemas
 */
export class SchemaValidator {
	/**
	 * Validate data for create operation. `assigned`: values the server sets itself after this (a
	 * relation's foreign key), which the conditions read; they are not returned.
	 */
	static validateCreate(schema: SerializedForm, data: any, assigned?: Record<string, any>): any {
		const validated = { ...data };

		// A client may not set a field the form does not let it edit
		this.settleLocks(components(schema), validated, { operation: 'create', assigned });

		// Validate types first (also normalizes select values in place)
		this.validateTypes(schema, validated);

		// Validate declared rules (required is enforced on create)
		this.validateRules(schema, validated, {
			enforceRequired: true,
			operation: 'create',
			conditions: { ...this.takenValues(schema, validated), ...(assigned ?? {}) },
		});

		// Filter fields (only allow fields in schema)
		return this.savedFields(schema, validated);
	}

	/**
	 * Validate data for update operation. `unsent`: stored values the client was not shown and so
	 * did not send (masked fields). Conditions read them; cross-field rules (`same`, your own) see
	 * dots there.
	 */
	static validateUpdate(
		schema: SerializedForm,
		data: any,
		existing?: Record<string, any> | null,
		unsent?: Record<string, any>,
	): any {
		const validated = { ...data };

		// A client may not change a field the form does not let it edit
		this.settleLocks(components(schema), validated, { operation: 'edit', existing: existing ?? undefined });

		// Validate types for provided fields (also normalizes select values)
		this.validateTypes(schema, validated);

		// For updates, required is enforced only for the fields the payload sends (partial
		// updates allowed: a field left out keeps its stored value, a field sent empty is
		// refused); all other declared rules apply to the fields that are present.
		this.validateRules(schema, validated, {
			enforceRequired: false,
			operation: 'edit',
			conditions: { ...(existing ?? {}), ...(unsent ?? {}), ...this.takenValues(schema, validated) },
			// A rule sees that a masked field the client did not send has a value, not which one:
			// `same:email` would let a user try addresses until one is accepted
			compared: maskAll(unsent ?? {}),
			existing: existing ?? undefined,
		});

		// Filter fields
		return this.savedFields(schema, validated);
	}

	/**
	 * Remove the values of fields the form does not let the client set: a field (or a
	 * section, group or tab around it) that is `disabled`, `readOnly` or `hidden` for
	 * this operation, and any field marked `dehydrated(false)`. `dehydrated(true)`
	 * keeps a locked field's value. Conditions are evaluated as the admin client does,
	 * against the submitted values over the stored record; a value the form does not take
	 * (a field this user's form lacks, the rest of a related record) decides nothing.
	 *
	 * In the rows of a Repeater a locked field keeps the value of its stored row (rows can be
	 * moved, added and deleted: see `pairRows`); in a new row it is removed.
	 *
	 * `assigned`: values the server sets itself (a relation's foreign key). They win.
	 */
	static dropLockedFields(
		schema: SerializedForm,
		data: Record<string, any>,
		operation: 'create' | 'edit',
		existing?: Record<string, any>,
		assigned?: Record<string, any>,
	): void {
		this.settleLocks(components(schema), data, { operation, existing, assigned });
		this.dropUnsaved(components(schema), data);
	}

	/** `dropLockedFields` for one value scope; keeps the `dehydrated(false)` fields, which rules still read. */
	private static settleLocks(fields: SerializedComponent[], data: Record<string, any>, scope: LockScope): void {
		const { operation, existing, assigned, outer } = scope;
		const read = (values: Record<string, any>) => {
			const own = { ...(existing ?? {}), ...values, ...(assigned ?? {}) };
			return outer ? rowScope(fields, outer, own) : own;
		};

		const sent = this.takenFrom(fields, data);
		let accepted = sent;
		// A stored record is edited step by step, as in the browser: a field can be set only when
		// the record, with the fields set so far, leaves it open. Else a record locked by its own
		// `status` would be opened by sending another status.
		if (existing) {
			accepted = {};
			for (;;) {
				const locked = this.lockedNames(fields, read(accepted), operation);
				const opened = Object.keys(sent).filter(name => !(name in accepted) && !locked.has(name));
				if (opened.length === 0) break;
				for (const name of opened) accepted[name] = sent[name];
			}
		}
		// A value that is dropped must not decide another field's lock: drop, then look again at
		// what is left, until nothing more is dropped. A field that only its own new value locks
		// (`status` once it is `paid`) is saved: the user could set it.
		let locked: Set<string>;
		for (;;) {
			locked = this.lockedNames(fields, read(accepted), operation);
			const locksItself = (name: string) => {
				const others = { ...accepted };
				delete others[name];
				return !this.lockedNames(fields, read(others), operation).has(name);
			};
			const kept = Object.entries(accepted).filter(([name]) => !locked.has(name) || locksItself(name));
			if (kept.length === Object.keys(accepted).length) break;
			accepted = Object.fromEntries(kept);
		}
		for (const name of Object.keys(sent)) if (!(name in accepted)) delete data[name];
		// A row is saved whole, so its locked fields are put back
		if (outer) {
			const kept = new Set<string>();
			for (const name of locked) {
				if (name in accepted || existing?.[name] === undefined) continue;
				data[name] = existing[name];
				kept.add(name);
			}
			settledRows.set(data, { stored: existing, kept });
		}

		const inner = read(accepted);
		const visit = (component: SerializedComponent): void => {
			if (!isArrayScope(component)) return getChildComponents(component).forEach(visit);
			const name = component.name;
			if (!name || !(name in accepted) || !Array.isArray(data[name])) return;
			const rowFields = getChildComponents(component);
			const stored: unknown[] = Array.isArray(existing?.[name]) ? existing[name] : [];
			const rows = (data[name] as unknown[]).map(row => (isPlainRow(row) ? { ...row } : row));
			data[name] = rows;
			if (!needsStoredRow(rowFields)) return;
			const pairs = this.pairRows(component, rows, stored, inner, operation);
			rows.forEach((row, index) => {
				if (isPlainRow(row)) {
					this.settleLocks(rowFields, row, { operation, existing: pairs.get(index), outer: inner });
				}
			});
		};
		fields.forEach(visit);
	}

	/** The fields that are locked while the form (or row) holds `values`. */
	private static lockedNames(
		fields: SerializedComponent[],
		values: Record<string, any>,
		operation: 'create' | 'edit',
	): Set<string> {
		const names = new Set<string>();
		const ctx = { data: values, operation };
		const visit = (component: SerializedComponent, parent?: FieldState): void => {
			const state = fieldState(component, ctx, parent);
			if (component.name && !isLayout(component)) {
				if (state.locked && (component as any).dehydrated !== true) names.add(component.name);
				if (isArrayScope(component)) return; // item fields belong to the rows
			}
			for (const child of getChildComponents(component)) visit(child, state);
		};
		for (const component of fields) visit(component);
		return names;
	}

	/**
	 * Which stored row each submitted row of a Repeater is (rows have no key, and can be moved, added
	 * and deleted). The browser sends a locked field back as it is stored, so a row belongs to the
	 * most similar of the stored rows with the same locked values. A field that is locked only in
	 * the stored or only in the submitted row does not have to be the same: the edit opened or
	 * closed it. A row whose locked values were changed belongs to the stored row at its place when
	 * something else of it is the same. Any other row is new, or, when the Repeater can't add or
	 * can't delete rows, one of those left.
	 */
	private static pairRows(
		repeater: SerializedComponent,
		rows: unknown[],
		stored: unknown[],
		outer: Record<string, any>,
		operation: 'create' | 'edit',
	): Map<number, Record<string, any>> {
		const pairs = new Map<number, Record<string, any>>();
		if (stored.length === 0) return pairs;
		const fields = getChildComponents(repeater);
		const names = fieldNames(fields);
		// Locked whatever the row holds: a key to look a row up by
		const fixed = this.fixedNames(fields);
		const keyOf = (values: string[], locked: boolean) =>
			JSON.stringify(values.filter((_, i) => fixed.has(names[i]) === locked));

		const describe = (row: unknown, at: number) => {
			if (!isPlainRow(row)) return undefined;
			const taken = this.takenFrom(fields, row);
			const values = names.map(name => comparable(taken[name]));
			const lockedNames = this.lockedNames(fields, rowScope(fields, outer, taken), operation);
			const locked = names.map(name => lockedNames.has(name));
			return { at, row, values, locked, lockedKey: keyOf(values, true), openKey: keyOf(values, false) };
		};
		type Described = NonNullable<ReturnType<typeof describe>>;
		const sent = rows.map(describe);
		const before = stored.map(describe);
		const free = new Set(before.filter((row): row is Described => row !== undefined));
		const take = (row: Described, from: Described) => {
			pairs.set(row.at, from.row);
			free.delete(from);
		};
		const left = () => sent.filter((row): row is Described => row !== undefined && !pairs.has(row.at));
		const index = (key: (row: Described) => string) => {
			const found = new Map<string, Described[]>();
			for (const row of free) {
				const list = found.get(key(row));
				if (list) list.push(row);
				else found.set(key(row), [row]);
			}
			return found;
		};

		// Unchanged rows, at their place and then moved
		const isSame = (a: Described, b: Described) => a.lockedKey === b.lockedKey && a.openKey === b.openKey;
		for (const row of left()) {
			const at = before[row.at];
			if (at && isSame(row, at)) take(row, at);
		}
		const whole = index(row => row.lockedKey + row.openKey);
		for (const row of left()) {
			const list = whole.get(row.lockedKey + row.openKey);
			const from = list?.find(candidate => free.has(candidate));
			if (from) take(row, from);
			while (list?.length && !free.has(list[0])) list.shift();
		}

		// Edited rows: the same locked values
		const alike = (row: Described, from: Described) =>
			row.values.filter((value, i) => value !== '' && value === from.values[i]).length;
		const isRow = (row: Described, from: Described, score: number) => {
			const agree = (test: (i: number) => boolean) =>
				row.values.every((value, i) => value === from.values[i] || !test(i));
			if (agree(i => row.locked[i] || from.locked[i])) return true;
			if (score === 0) return false;
			if (agree(i => row.locked[i] && from.locked[i])) return true;
			// Only locked values were left out (a program that sends back what it may edit)
			return row.values.every((value, i) => value === from.values[i] || (from.locked[i] && value === ''));
		};
		const byLocked = index(row => row.lockedKey);
		const byOpen = index(row => row.openKey);
		const nearest = (list: Described[] = [], at: number) => {
			if (list.length <= MAX_CANDIDATES) return list;
			const next = list.findIndex(row => row.at >= at);
			const start = Math.max(0, (next === -1 ? list.length : next) - MAX_CANDIDATES / 2);
			return list.slice(start, start + MAX_CANDIDATES);
		};
		const matches: { row: Described; from: Described; score: number; distance: number }[] = [];
		for (const row of left()) {
			const candidates = new Set([
				...nearest(byLocked.get(row.lockedKey), row.at),
				...nearest(byOpen.get(row.openKey), row.at),
			]);
			for (const from of candidates) {
				const score = alike(row, from);
				if (isRow(row, from, score)) {
					matches.push({ row, from, score, distance: Math.abs(from.at - row.at) });
				}
			}
		}
		matches.sort((a, b) => b.score - a.score || a.distance - b.distance);
		for (const { row, from } of matches) if (!pairs.has(row.at) && free.has(from)) take(row, from);

		// The one it matched may be taken by now. A new row has no value in a field that is always
		// locked, so a row that has one is a stored row with that value.
		const hasFixedValue = (row: Described) => row.values.some((value, i) => value !== '' && fixed.has(names[i]));
		for (const row of left()) {
			const list = byLocked.get(row.lockedKey);
			while (list?.length && !free.has(list[0])) list.shift();
			if (list?.length && (hasFixedValue(row) || isRow(row, list[0], alike(row, list[0])))) take(row, list[0]);
		}

		// Locked values that are not as stored, and not those of another row
		for (const row of left()) {
			const at = before[row.at];
			if (!at || !free.has(at) || alike(row, at) === 0) continue;
			if (row.values.some((value, i) => at.locked[i] && value !== '')) take(row, at);
		}
		const { addable, deletable } = repeater as any;
		if (addable === false || deletable === false) {
			const others = left().filter(row => {
				const at = before[row.at];
				if (at && free.has(at)) take(row, at);
				return !pairs.has(row.at);
			});
			const remaining = [...free];
			others.forEach((row, i) => remaining[i] && take(row, remaining[i]));
		}
		return pairs;
	}

	/** The fields that are locked by themselves or by what is around them, without a condition. */
	private static fixedNames(fields: SerializedComponent[]): Set<string> {
		const names = new Set<string>();
		const visit = (component: SerializedComponent, around: boolean): void => {
			const c = component as any;
			const locked =
				around ||
				(!c.hiddenWhen && !c.hiddenFn && c.hidden === true) ||
				(!c.disabledWhen && !c.disabledFn && c.disabled === true) ||
				(!c.readOnlyFn && c.readOnly === true);
			if (component.name && !isLayout(component)) {
				if (locked && c.dehydrated !== true) names.add(component.name);
				if (isArrayScope(component)) return;
			}
			for (const child of getChildComponents(component)) visit(child, locked);
		};
		for (const field of fields) visit(field, false);
		return names;
	}

	/** Remove the fields the form shows but never saves (`dehydrated(false)`), in rows too. */
	private static dropUnsaved(fields: SerializedComponent[], data: Record<string, any>): void {
		for (const component of fields) {
			const name = component.name;
			if (name && !isLayout(component) && (component as any).dehydrated === false) delete data[name];
			const children = getChildComponents(component);
			if (!isArrayScope(component)) this.dropUnsaved(children, data);
			else if (name && Array.isArray(data[name])) {
				data[name] = data[name].map((row: unknown) => {
					if (!isPlainRow(row)) return row;
					const kept = { ...row };
					this.dropUnsaved(children, kept);
					return kept;
				});
			}
		}
	}

	/** What is saved of validated data: the form's own fields without the `dehydrated(false)` ones. */
	private static savedFields(schema: SerializedForm, data: any): any {
		const saved = this.filterFields(schema, data);
		this.dropUnsaved(components(schema), saved);
		return saved;
	}

	/**
	 * Filter data to only include fields in schema
	 */
	static filterFields(schema: SerializedForm, data: any, includedFields: string[] = []): any {
		const filtered: any = {};
		const allowedFields = [...includedFields, ...this.getAllowedFields(schema)];

		for (const field of allowedFields) {
			if (data[field] !== undefined) {
				filtered[field] = data[field];
			}
		}

		for (const component of (schema.components || []) as SerializedComponent[]) {
			this.pruneArrayRows(component, filtered);
		}

		return filtered;
	}

	/**
	 * What a form takes of `data`, without checking it: its own fields, the declared fields of a
	 * Repeater's rows, and the key of a select that holds a whole record. A copy.
	 */
	static takenValues(schema: SerializedForm, data: Record<string, any>): Record<string, any> {
		return this.takenFrom(components(schema), data);
	}

	private static takenFrom(fields: SerializedComponent[], data: Record<string, any>): Record<string, any> {
		const taken: Record<string, any> = {};
		for (const name of fieldNames(fields)) if (data[name] !== undefined) taken[name] = data[name];
		const visit = (component: SerializedComponent): void => {
			const value = component.name ? taken[component.name] : undefined;
			if (isArrayScope(component)) {
				if (!Array.isArray(value)) return;
				const children = getChildComponents(component);
				taken[component.name!] = value.map(row => (isPlainRow(row) ? this.takenFrom(children, row) : row));
				return;
			}
			if (component.type === 'select' && value) {
				taken[component.name!] = this.normalizeSelectValue(value, !!component.multiple);
			}
			getChildComponents(component).forEach(visit);
		};
		fields.forEach(visit);
		return taken;
	}

	/**
	 * Keep only the declared item fields in the rows of a Repeater (any array-scope
	 * container), nested ones too, so a client can't store extra keys in a JSON column.
	 */
	private static pruneArrayRows(component: SerializedComponent, data: Record<string, any>): void {
		if (isArrayScope(component)) {
			const rows = component.name ? data[component.name] : undefined;
			if (!Array.isArray(rows)) return;
			const itemFields: string[] = [];
			for (const child of getChildComponents(component)) collectFieldNames(child, itemFields);
			data[component.name as string] = rows.map(row => {
				if (!isPlainRow(row)) return row;
				const kept: Record<string, any> = {};
				for (const field of itemFields) if (row[field] !== undefined) kept[field] = row[field];
				for (const child of getChildComponents(component)) this.pruneArrayRows(child, kept);
				return kept;
			});
			return;
		}
		for (const child of getChildComponents(component)) this.pruneArrayRows(child, data);
	}

	/**
	 * Get all allowed (parent-scope) field names from schema, via the shared
	 * declarative traversal — layout containers are transparent, array-scope
	 * containers (repeaters) contribute only their own name.
	 */
	static getAllowedFields(schema: SerializedForm): string[] {
		const fields: string[] = [];
		for (const component of (schema.components || []) as SerializedComponent[]) {
			collectFieldNames(component, fields);
		}
		return fields;
	}

	/**
	 * Validate field types
	 */
	static validateTypes(schema: SerializedForm, data: any): void {
		for (const component of components(schema)) {
			this.validateComponentType(component, data);
		}
	}

	/**
	 * Validate type for a single component
	 */
	private static validateComponentType(component: SerializedComponent, data: any): void {
		if (isLayout(component)) {
			for (const child of getChildComponents(component)) {
				this.validateComponentType(child, data);
			}
			return;
		}

		if (!component.name || data[component.name] === undefined || isKept(data, component.name)) {
			return;
		}
		// Never saved, only read by conditions
		if ((component as any).dehydrated === false) return;

		const value = data[component.name];

		// Skip null/empty values (handled by required validation)
		if (value === null || value === '') {
			return;
		}

		// A Repeater (any array-scope container) holds a list of rows, each an object whose
		// fields are checked like the form's own.
		if (isArrayScope(component)) {
			if (!Array.isArray(value)) {
				throw typeError(component, 'validation.type.array');
			}
			if (!value.every(isPlainRow)) {
				throw typeError(component, 'validation.type.array_items');
			}
			for (const row of value) {
				for (const child of getChildComponents(component)) this.validateComponentType(child, row);
			}
			return;
		}

		// Validate based on component type
		switch (component.type) {
			// Components serialize as kebab-case names; the older names stay accepted
			// for hand-built schemas.
			case 'text-input':
			case 'textinput':
			case 'textarea':
			case 'richEditor':
			case 'color-picker':
			case 'colorpicker':
			case 'date-time-picker':
			case 'datetimepicker':
				// A number input (`.type('number')` / `.numeric()`) sends a JSON number
				if (typeof value === 'number' && (component as any).inputType === 'number' && Number.isFinite(value)) {
					break;
				}
				if (typeof value !== 'string') {
					throw typeError(component, 'validation.type.string');
				}
				break;

			case 'radio':
				if (typeof value !== 'string' && typeof value !== 'number') {
					throw typeError(component, 'validation.type.string');
				}
				this.checkStaticOptions(component, [value]);
				break;

			// A hidden input carries one plain value, never an object the ORM would
			// turn into a related row.
			case 'hidden':
				if (typeof value === 'object') {
					throw typeError(component, 'validation.type.string');
				}
				break;

			case 'select': {
				// Relationship selects may arrive as populated objects or numeric FKs from the API
				const normalized = this.normalizeSelectValue(value, !!component.multiple);
				data[component.name] = normalized;

				if (component.multiple) {
					if (!Array.isArray(normalized)) {
						throw typeError(component, 'validation.type.array');
					}
					const hasInvalidItem = normalized.some(
						item => item !== null && item !== '' && typeof item !== 'string' && typeof item !== 'number',
					);
					if (hasInvalidItem) {
						throw typeError(component, 'validation.type.array_items');
					}
				} else if (typeof normalized !== 'string' && typeof normalized !== 'number') {
					throw typeError(component, 'validation.type.string');
				}
				this.checkStaticOptions(component, Array.isArray(normalized) ? normalized : [normalized]);
				break;
			}

			case 'tags-input':
			case 'tags':
				// Tags input should always be an array
				if (!Array.isArray(value)) {
					throw typeError(component, 'validation.type.array');
				}
				break;

			case 'checkbox':
			case 'toggle':
				if (typeof value !== 'boolean') {
					throw typeError(component, 'validation.type.boolean');
				}
				break;

			case 'repeater':
				if (!Array.isArray(value)) {
					throw typeError(component, 'validation.type.array');
				}
				break;
		}
	}

	/**
	 * A select or radio with a fixed list of options accepts only those values
	 * (not when it creates options or lists related records).
	 */
	private static checkStaticOptions(component: SerializedComponent, values: unknown[]): void {
		const c = component as any;
		if (c.creatable || c.relationship) return;
		const options = c.options;
		// Per-request options (`options(async …)`) are checked even when there are none:
		// an empty or unresolved list accepts no value (fail closed)
		const perRequest = c.asyncOptions === true;
		if (!perRequest && (!options || typeof options !== 'object' || Array.isArray(options))) return;
		const allowed = new Set(
			options && typeof options === 'object' && !Array.isArray(options) ? Object.keys(options) : [],
		);
		if (allowed.size === 0 && !perRequest) return;
		for (const v of values) {
			if (v === null || v === '' || v === undefined) continue;
			if (!allowed.has(String(v))) {
				const label = ((component.label as string) || component.name) ?? '';
				throw new ValidationError({
					message: formatValidationMessage('validation.invalid_option', { label }),
					field: component.name,
					rule: 'in',
					messageKey: 'validation.invalid_option',
					params: { label },
				});
			}
		}
	}

	/**
	 * Validate field rules
	 */
	static validateRules(schema: SerializedForm, data: any, opts: RuleOptions): void {
		for (const component of components(schema)) {
			this.validateComponentRules(component, data, opts);
		}
	}

	/**
	 * Validate rules for a single component by delegating to the shared
	 * ValidationEngine — the SAME engine the React frontend uses, so server and
	 * client agree on every rule and message.
	 */
	private static validateComponentRules(component: SerializedComponent, data: any, opts: RuleOptions): void {
		const conditions = opts.conditions ?? data;
		const state = fieldState(component, { data: conditions, operation: opts.operation }, opts.parent);

		// Pure layout container (Section/Group/Tabs/Tab): children share the parent
		// value scope — recurse with the same data.
		if (isLayout(component)) {
			for (const child of getChildComponents(component)) {
				this.validateComponentRules(child, data, { ...opts, parent: state });
			}
			return;
		}

		if (!component.name || isKept(data, component.name)) return;

		// Nobody can fill in a field the form hides or locks: it is not required
		const fillable = !state.hidden && (!state.locked || (component as any).dehydrated === true);
		this.applyRules(component, data[component.name], data, opts, fillable);
		if (fillable) this.checkItemCount(component, data[component.name], opts);

		// Array-scope container (Repeater): the container's own rules ran against the
		// array (e.g. required/min item count); now validate each item-template field
		// against each element — its own value scope. This keeps the server in step with
		// the client, which validates every row.
		const items = data[component.name];
		if (!isArrayScope(component) || !Array.isArray(items)) return;
		const children = getChildComponents(component);
		for (const item of items) {
			const row = isPlainRow(item) ? item : {};
			for (const child of children) {
				this.validateComponentRules(child, row, {
					...opts,
					parent: fillable ? undefined : state,
					existing: settledRows.get(row)?.stored,
					conditions: rowScope(children, conditions, row),
					// Names the row does not have are the form's, as in the browser
					compared: { ...(opts.compared ?? {}), ...data },
				});
			}
		}
	}

	/**
	 * The limits of a list (Repeater, TagsInput), which the browser keeps too: `minItems`,
	 * `maxItems`, and for a Repeater `addable(false)` and `deletable(false)` once it is stored.
	 */
	private static checkItemCount(component: SerializedComponent, value: unknown, opts: RuleOptions): void {
		const { minItems, maxItems, addable, deletable } = component as any;
		const count = Array.isArray(value) ? value.length : value === null && isArrayScope(component) ? 0 : undefined;
		if (count === undefined) return;
		const before = opts.existing?.[component.name as string];
		const stored = Array.isArray(before) ? before.length : undefined;
		const refuse = (rule: string, param?: number) => {
			const params = { label: ((component.label as string) || component.name) ?? '', param };
			const messageKey = `validation.${rule}`;
			const message = formatValidationMessage(messageKey, params);
			throw new ValidationError({ message, field: component.name, rule, messageKey, params });
		};
		// A stored list that is already shorter or longer can be saved, but not shrink or grow
		if (typeof minItems === 'number' && count < Math.min(minItems, stored ?? minItems))
			refuse('min_items', minItems);
		if (typeof maxItems === 'number' && count > Math.max(maxItems, stored ?? 0)) refuse('max_items', maxItems);
		if (!isArrayScope(component) || stored === undefined) return;
		if (addable === false && count > stored) refuse('items_not_addable');
		if (deletable === false && count < stored) refuse('items_not_deletable');
	}

	/**
	 * Run a single field's rules through the shared engine against `value`,
	 * resolving conditions against `allValues` (the current value scope), and
	 * throw the first violation as a ValidationError.
	 */
	private static applyRules(
		component: SerializedComponent,
		value: any,
		allValues: any,
		opts: RuleOptions,
		fillable: boolean,
	): void {
		const declared = this.extractRuleStrings(component, allValues, opts);
		const ruleStrings = fillable ? declared : declared.filter(rule => rule !== 'required');
		if (ruleStrings.length === 0) return;

		// `required` runs even when absent; all other rules only apply to fields
		// that are actually present in the payload.
		if (value === undefined && !ruleStrings.includes('required')) return;

		const messages = (component as any).validation?.messages as Record<string, string> | undefined;
		const violations = ValidationEngine.validateValue(value, ruleStrings, {
			allValues: { ...(opts.compared ?? {}), ...allValues },
			field: component.name,
			label: component.label as string | undefined,
			messages,
		});

		if (violations.length > 0) {
			const v = violations[0];
			throw new ValidationError({
				message: v.message,
				field: v.field,
				rule: v.rule,
				messageKey: v.messageKey,
				params: v.params,
			});
		}
	}

	/**
	 * Collect the rule strings that apply to a component for this operation.
	 * Reads the serialized `validation.rules` (objects `{ rule, condition }`) and
	 * also tolerates a flat `rules` array. Conditions are resolved server-side;
	 * `required` is dropped on update (partial updates allowed).
	 */
	private static extractRuleStrings(component: SerializedComponent, data: any, opts: RuleOptions): string[] {
		const raw =
			(component as any).validation?.rules ??
			(Array.isArray((component as any).rules) ? (component as any).rules : []);

		const out: string[] = [];
		const conditionData = opts.conditions ?? data;

		// Honor a flat `required: true` flag (hand-built/plugin schemas) as an
		// implicit required rule, in addition to any rules under `validation`.
		if (
			(component as any).required === true &&
			(opts.enforceRequired || (component.name !== undefined && component.name in (data ?? {})))
		) {
			out.push('required');
		}

		for (const entry of raw as any[]) {
			let rule: unknown;
			let condition: unknown;
			if (entry && typeof entry === 'object' && 'rule' in entry) {
				rule = (entry as any).rule;
				condition = (entry as any).condition;
			} else {
				rule = entry;
			}

			if (typeof rule !== 'string') continue;
			// On update, `required` applies to a field the payload sends (an empty value is refused)
			if (!opts.enforceRequired && rule === 'required' && !(component.name && component.name in (data ?? {})))
				continue;
			if (!resolveValidationCondition(condition, { data: conditionData, operation: opts.operation })) continue;

			out.push(rule);
		}
		return out;
	}

	/**
	 * Normalize select values: populated relations `{ id, ... }` → id, preserve string/number ids.
	 */
	private static normalizeSelectValue(value: any, multiple: boolean): any {
		if (multiple) {
			if (!Array.isArray(value)) {
				return value;
			}
			return value.map(item => this.extractSelectId(item));
		}
		return this.extractSelectId(value);
	}

	private static extractSelectId(value: any): any {
		if (value == null || value === '') {
			return value;
		}
		if (typeof value === 'object' && !Array.isArray(value)) {
			const id = value._id ?? value.id;
			if (id !== undefined && id !== null) {
				return id;
			}
		}
		return value;
	}
}
