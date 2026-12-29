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
	/** Values of the form's own scope that were not sent but that conditions may read */
	unsent?: Record<string, any>;
}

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
	 * relation's foreign key), which the conditions of locked fields read; they are not returned.
	 */
	static validateCreate(schema: SerializedForm, data: any, assigned?: Record<string, any>): any {
		const validated = { ...data };

		// A client may not set a field the form does not let it edit
		this.dropLockedFields(schema, validated, 'create', undefined, assigned);

		// Validate types first (also normalizes select values in place)
		this.validateTypes(schema, validated);

		// Validate declared rules (required is enforced on create)
		this.validateRules(schema, validated, { enforceRequired: true, operation: 'create' });

		// Filter fields (only allow fields in schema)
		return this.filterFields(schema, validated);
	}

	/**
	 * Validate data for update operation. `unsent`: stored values the client was not shown and so
	 * did not send (masked fields), which the rules' conditions still read. Cross-field rules
	 * (`same`, your own) see dots there.
	 */
	static validateUpdate(
		schema: SerializedForm,
		data: any,
		existing?: Record<string, any> | null,
		unsent?: Record<string, any>,
	): any {
		const validated = { ...data };

		// A client may not change a field the form does not let it edit
		this.dropLockedFields(schema, validated, 'edit', existing ?? undefined);

		// Validate types for provided fields (also normalizes select values)
		this.validateTypes(schema, validated);

		// For updates, required is enforced only for the fields the payload sends (partial
		// updates allowed: a field left out keeps its stored value, a field sent empty is
		// refused); all other declared rules apply to the fields that are present.
		this.validateRules(schema, validated, { enforceRequired: false, operation: 'edit', unsent });

		// Filter fields
		return this.filterFields(schema, validated);
	}

	/**
	 * Remove the values of fields the form does not let the client set: a field (or a
	 * section, group or tab around it) that is `disabled`, `readOnly` or `hidden` for
	 * this operation, and any field marked `dehydrated(false)`. `dehydrated(true)`
	 * keeps a locked field's value. Conditions are evaluated as the admin client does,
	 * against the submitted values over the stored record; a value the form does not take
	 * (a field this user's form lacks, the rest of a related record) decides nothing.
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
		/** The fields that may not be set when the form holds `values`. */
		const lockedWith = (values: Record<string, any>): Set<string> => {
			const ctx = { data: { ...(existing ?? {}), ...values, ...(assigned ?? {}) }, operation };
			const names = new Set<string>();
			const visit = (component: SerializedComponent, parentLocked: boolean): void => {
				const c = component as any;
				const locked =
					parentLocked ||
					evaluateFieldState(c.hiddenWhen ?? c.hiddenFn ?? c.hidden, ctx) ||
					evaluateFieldState(c.disabledWhen ?? c.disabledFn ?? c.disabled, ctx) ||
					evaluateFieldState(c.readOnlyFn ?? c.readOnly, ctx);
				if (component.name && !isLayout(component)) {
					const keep = c.dehydrated === true || (c.dehydrated !== false && !locked);
					if (!keep) names.add(component.name);
					if (isArrayScope(component)) return; // item fields belong to the array's own scope
				}
				for (const child of getChildComponents(component)) visit(child, locked);
			};
			for (const component of (schema.components || []) as SerializedComponent[]) visit(component, false);
			return names;
		};

		const sent = this.takenValues(schema, data);
		let accepted = sent;
		// A stored record is edited step by step, as in the browser: a field can be set only when
		// the record, with the fields set so far, leaves it open. Else a record locked by its own
		// `status` would be opened by sending another status.
		if (existing) {
			accepted = {};
			for (;;) {
				const locked = lockedWith(accepted);
				const opened = Object.keys(sent).filter(name => !(name in accepted) && !locked.has(name));
				if (opened.length === 0) break;
				for (const name of opened) accepted[name] = sent[name];
			}
		}
		// A value that is dropped must not decide another field's lock: drop, then look again at
		// what is left, until nothing more is dropped.
		for (;;) {
			const locked = lockedWith(accepted);
			const kept = Object.entries(accepted).filter(([name]) => !locked.has(name));
			if (kept.length === Object.keys(accepted).length) break;
			accepted = Object.fromEntries(kept);
		}
		for (const name of Object.keys(sent)) if (!(name in accepted)) delete data[name];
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
		const take = (components: SerializedComponent[], values: Record<string, any>): Record<string, any> => {
			const taken = { ...values };
			const visit = (component: SerializedComponent): void => {
				const value = component.name ? taken[component.name] : undefined;
				if (isArrayScope(component)) {
					if (!Array.isArray(value)) return;
					const children = getChildComponents(component);
					taken[component.name!] = value.map(row => (isPlainRow(row) ? take(children, row) : row));
				} else if (component.type === 'select' && value) {
					taken[component.name!] = this.normalizeSelectValue(value, !!component.multiple);
				}
				if (isLayout(component)) getChildComponents(component).forEach(visit);
			};
			components.forEach(visit);
			return taken;
		};
		return take((schema.components || []) as SerializedComponent[], this.filterFields(schema, data));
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
		const components = schema.components || [];
		for (const component of components) {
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

		if (!component.name || data[component.name] === undefined) {
			return;
		}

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
		const components = schema.components || [];
		for (const component of components) {
			this.validateComponentRules(component, data, opts);
		}
	}

	/**
	 * Validate rules for a single component by delegating to the shared
	 * ValidationEngine — the SAME engine the React frontend uses, so server and
	 * client agree on every rule and message.
	 */
	private static validateComponentRules(component: SerializedComponent, data: any, opts: RuleOptions): void {
		// Pure layout container (Section/Group/Tabs/Tab): children share the parent
		// value scope — recurse with the same data.
		if (isLayout(component)) {
			for (const child of getChildComponents(component)) {
				this.validateComponentRules(child, data, opts);
			}
			return;
		}

		if (!component.name) return;

		// Array-scope container (Repeater): validate the container's own rules
		// against the array (e.g. required/min item count), then validate each
		// item-template field against each element — its own value scope. This
		// keeps the server in step with the client, which validates every row.
		if (isArrayScope(component)) {
			this.applyRules(component, data[component.name], data, opts);

			const items = data[component.name];
			if (Array.isArray(items)) {
				const childComponents = getChildComponents(component);
				for (const item of items) {
					const itemScope = item && typeof item === 'object' ? item : {};
					for (const child of childComponents) {
						this.validateComponentRules(child, itemScope, { ...opts, unsent: undefined });
					}
				}
			}
			return;
		}

		// Plain value-bearing field.
		this.applyRules(component, data[component.name], data, opts);
	}

	/**
	 * Run a single field's rules through the shared engine against `value`,
	 * resolving conditions against `allValues` (the current value scope), and
	 * throw the first violation as a ValidationError.
	 */
	private static applyRules(component: SerializedComponent, value: any, allValues: any, opts: RuleOptions): void {
		const ruleStrings = this.extractRuleStrings(component, allValues, opts);
		if (ruleStrings.length === 0) return;

		// `required` runs even when absent; all other rules only apply to fields
		// that are actually present in the payload.
		if (value === undefined && !ruleStrings.includes('required')) return;

		const messages = (component as any).validation?.messages as Record<string, string> | undefined;
		const violations = ValidationEngine.validateValue(value, ruleStrings, {
			// A rule sees that a masked field the client did not send has a value, not which one:
			// `same:email` would let a user try addresses until one is accepted
			allValues: opts.unsent ? { ...maskAll(opts.unsent), ...allValues } : allValues,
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
		const conditionData = opts.unsent ? { ...opts.unsent, ...data } : data;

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
