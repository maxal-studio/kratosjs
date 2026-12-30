import { Reference, Utils, type EntityMetadata, type EntityProperty } from '@mikro-orm/core';
import type { Panel } from '../Panel';
import type { ResourceClass } from '../BaseResource';
import type { AuthUser } from '../auth/types';
import type { RegisteredResource } from './types';
import { FieldMask, looksMasked, type ResolvedReveal } from '../resource/mask';
import { ValidationError } from '../resource/types';
import { formatValidationMessage } from '../validation/messages';
import { collectFieldNames, getChildComponents, isArrayScope, traverseComponent } from '../utils/formSchemaTraversal';
import type { SerializedComponent, SerializedForm } from '../formbuilder/types';
import type { FormBuilder } from '../formbuilder/form/FormBuilder';
import type { Resource } from '../Resource';
import { resolveFormOptions, type OptionsContext } from '../formbuilder/perRequestOptions';
import { SchemaValidator } from '../validators/SchemaValidator';
import { fieldsShownTo } from './recordAccess';
import type { GroupingConfig, SearchMode } from '../tablebuilder/types';

type Row = Record<string, any>;
type Masks = Map<string, FieldMask>;
/** The copies made so far, per masks they were made with (rows may hold one object twice, or a cycle). */
type Seen = Map<Masks, Map<object, unknown>>;

/** The column types whose cells can be edited in the table. */
const EDITABLE_COLUMNS = new Set(['textinput', 'select', 'checkbox', 'toggle']);

/** A record or embedded object, not a value that is an object (a date, bytes, an ObjectId). */
const isRow = (value: unknown): value is Row =>
	typeof value === 'object' &&
	value !== null &&
	!Array.isArray(value) &&
	!(value instanceof Date) &&
	!ArrayBuffer.isView(value) &&
	!('_bsontype' in value);

/**
 * What JSON would carry of an ORM object (an entity, a Collection, a Reference): a plain copy
 * without the entity's `hidden` properties. Copying the instance's own fields instead would
 * lose its `toJSON` and send them. Anything else is returned as it is.
 */
const toPlain = (value: Row): unknown => (typeof value.toJSON === 'function' ? value.toJSON() : value);

/** The masks a resource class declares (`false` entries left out). */
function declaredMasks(resourceClass: ResourceClass): Masks {
	const out: Masks = new Map();
	for (const [name, mask] of Object.entries(resourceClass.maskedFields ?? {})) {
		if (mask instanceof FieldMask) out.set(name, mask);
	}
	return out;
}

/** What {@link PanelMasking.guardWrite} needs to know about the user who writes. */
export interface GuardedWrite {
	user: AuthUser | undefined;
	instance: Resource;
	/** The form this user sees, which decides the fields the write takes. */
	form?: SerializedForm;
	operation?: 'create' | 'edit';
	/** The stored records the write is about (none for a new one). */
	stored?: Row[];
	/** Those records as this user reads them (masks come after). Required with `stored`; called when a mask was sent. */
	shownRows?: () => Promise<unknown[]>;
}

/** What the resources of the panel mask, per entity. */
interface MaskIndex {
	/** Whether any resource masks anything: without one, every method is a no-op. */
	active: boolean;
	/** Every entity's masks by property name, with the entities it extends or that extend it. */
	entities: Map<EntityMetadata, Masks>;
	/** A resource's own rows: its entity's masks without the ones it opts out of. */
	resources: Map<RegisteredResource, Masks>;
	/** Per entity, computed on first use: they are asked for every row. */
	families: Map<EntityMetadata, EntityMetadata[]>;
	names: Map<EntityMetadata, Map<string, string[]>>;
	nested: Map<EntityMetadata, EntityProperty[]>;
}

const NO_MASKS: Masks = new Map();

/**
 * Masked fields (`static maskedFields`): the one place that decides what leaves the panel
 * instead of a masked value. A mask belongs to the **entity**: every resource on it (and on the
 * entities it extends, or that extend it) shows the mask, and so does a related record inside
 * another resource's row. A resource shows the value only when it opts out (`email: false`).
 *
 * The controllers call {@link rows} after `dataFilter` and `onRead` and before formatters,
 * titles and media, so everything computed for the answer sees the mask.
 */
export class PanelMasking {
	private cached?: MaskIndex;

	constructor(private readonly panel: Panel) {}

	/** Forget what was computed (a resource was registered). */
	reset(): void {
		this.cached = undefined;
	}

	/** Whether any resource of the panel masks a field. */
	get active(): boolean {
		return this.index.active;
	}

	/** The masked properties of a resource's own rows (empty when it masks nothing). */
	fieldsOf(registered: RegisteredResource): string[] {
		return [...this.masksOf(registered).keys()];
	}

	/** The names a resource's rows carry its masked values under (MikroORM's `serializedName` too). */
	rowNamesOf(registered: RegisteredResource): Set<string> {
		const names = new Set<string>();
		const meta = this.metaOf(registered);
		for (const field of this.masksOf(registered).keys()) {
			for (const name of this.rowNames(meta, field)) names.add(name);
		}
		return names;
	}

	/** The names a masked property has in this resource's rows, forms and tables. */
	namesFor(registered: RegisteredResource, field: string): string[] {
		return this.rowNames(this.metaOf(registered), field);
	}

	/** The masked property a form, a table or a row names: by its own name or another of its names. */
	fieldFor(registered: RegisteredResource, name: string): string | undefined {
		const meta = this.metaOf(registered);
		const fields = this.fieldsOf(registered);
		return fields.includes(name) ? name : fields.find(field => this.rowNames(meta, field).includes(name));
	}

	/** The name a record carries a property under, or undefined when it has none of them. */
	rowNameIn(registered: RegisteredResource, field: string, record: Row): string | undefined {
		return this.namesFor(registered, field).find(name => record[name] !== undefined);
	}

	/** A resource's rows as copies with every masked value replaced, related records included. */
	rows<T = any>(registered: RegisteredResource, rows: T[]): T[] {
		if (!this.active || !rows?.length) return rows;
		const meta = this.metaOf(registered);
		const masks = this.masksOf(registered);
		const seen: Seen = new Map();
		return rows.map(row => this.maskValue(row, meta, masks, seen) as T);
	}

	/** {@link rows} for one record (`null` and `undefined` stay). */
	row<T = any>(registered: RegisteredResource, row: T): T {
		return row == null ? row : this.rows(registered, [row])[0];
	}

	/**
	 * Whether a path of a resource (`email`, `customer.email`, `customer->email`) ends at a
	 * masked property. The first step honours the resource's opt-outs.
	 */
	isMasked(registered: RegisteredResource, path: unknown): boolean {
		return this.maskAt(registered, path) !== undefined;
	}

	/**
	 * The search fields of a list without the masked ones, and the search mode of a masked
	 * field that may be searched by its whole value (`search: 'exact'`).
	 */
	searchable(registered: RegisteredResource, fields: string[]): { fields: string[]; exact: string[] } {
		const exact: string[] = [];
		const kept = fields.filter(field => {
			const mask = this.maskAt(registered, field);
			if (!mask) return true;
			// Only the resource's own declaration opens the search, for its own property
			if (declaredMasks(registered.resourceClass).get(field)?.search !== 'exact') return false;
			exact.push(field);
			return true;
		});
		return { fields: kept, exact };
	}

	/**
	 * A resource's search: the fields without masked ones (`undefined` when none was taken out:
	 * the caller's default applies) and the modes with `exact` forced on masked fields.
	 */
	search(
		registered: RegisteredResource,
		fields: string[],
		modes: Record<string, SearchMode> | undefined,
	): { searchFields?: string[]; searchModes?: Record<string, SearchMode> } {
		if (!this.active) return modes ? { searchModes: modes } : {};
		const { fields: kept, exact } = this.searchable(registered, fields);
		const merged = { ...(modes ?? {}) };
		for (const field of exact) merged[field] = 'exact';
		return {
			...(kept.length < fields.length ? { searchFields: kept } : {}),
			...(Object.keys(merged).length > 0 ? { searchModes: merged } : {}),
		};
	}

	/**
	 * The table a client may use: no sorting, searching, filtering or rule on a masked field
	 * (each would let a user guess the value). The same object when nothing is masked.
	 */
	table<T = any>(registered: RegisteredResource, schema: T): T {
		if (!this.active || !schema) return schema;
		const table = schema as any;
		const masked = (path: unknown) => this.isMasked(registered, path);
		const columns = (table.columns ?? []).map((column: any) => {
			if (!column?.name) return column;
			const next = { ...column };
			if (next.sortable && (masked(next.name) || masked(next.sortColumn))) next.sortable = false;
			if (next.searchable) {
				const own = Array.isArray(next.searchColumns) && next.searchColumns.length > 0;
				const { fields } = this.searchable(registered, own ? next.searchColumns : [next.name]);
				if (fields.length === 0) next.searchable = false;
				else if (own) next.searchColumns = fields;
			}
			return next;
		});
		const filters = (table.filters ?? [])
			.filter((filter: any) => !masked(filter?.name))
			.map((filter: any) =>
				Array.isArray(filter?.constraints)
					? { ...filter, constraints: filter.constraints.filter((c: any) => !masked(c?.name)) }
					: filter,
			);
		return {
			...table,
			columns,
			...(table.filters ? { filters } : {}),
			...(table.defaultSort && masked(table.defaultSort.column) ? { defaultSort: undefined } : {}),
		};
	}

	/**
	 * Refuse a filter whose structured value reaches a masked field: a custom filter named like
	 * a relation takes `{ customer: { email: … } }`, which would let a user guess the value.
	 */
	assertFilters(registered: RegisteredResource, filters: Record<string, unknown> | undefined): void {
		if (!this.active || !filters) return;
		const visit = (path: string, value: unknown): void => {
			if (this.isMasked(registered, path)) {
				throw new ValidationError({
					message: formatValidationMessage('validation.invalid', { label: path }),
					field: path,
					rule: 'list_query',
					messageKey: 'validation.invalid',
					params: { label: path },
				});
			}
			if (Array.isArray(value)) value.forEach(item => visit(path, item));
			else if (isRow(value)) for (const [key, item] of Object.entries(value)) visit(`${path}.${key}`, item);
		};
		for (const [name, value] of Object.entries(filters)) visit(name, value);
	}

	/**
	 * Refuse a grouped list that would answer a masked value: a group by the field holds the
	 * value itself, and so do `min`, `max`, `first` and `last` of it.
	 */
	assertGrouping(registered: RegisteredResource, grouping: GroupingConfig | undefined): void {
		if (!grouping || !this.active) return;
		const fields = [
			...(grouping.by ?? []),
			...(grouping.metrics ?? []).map(metric => (metric as { field?: string }).field),
			grouping.labelField,
		];
		const field = fields.find(name => this.isMasked(registered, name));
		if (field) {
			throw new Error(
				`[kratosjs] Resource "${registered.resourceClass.getSlug()}" groups its table by or over "${field}", which is masked (maskedFields): the group would show the value.`,
			);
		}
	}

	/**
	 * Keep masks out of the database and out of an action's data. Changes `data`:
	 *
	 * 1. The masks inside a related record sent with its key are dropped (a relation select that holds
	 *    the whole record: only the key is saved).
	 * 2. A mask in a field the form does not take from this user (not in it, or locked) is dropped
	 *    like any value there, right or wrong: the answer must not tell whether a guess is right.
	 * 3. A mask sent back unchanged is dropped: a masked field sent as exactly what this user was
	 *    shown.
	 * 4. Any other text holding `••` in what the form takes is refused, wherever it is (a client that sends back what it was
	 *    shown would else save dots over the value), unless a stored field this user is shown
	 *    already holds that text.
	 */
	async guardWrite(
		registered: RegisteredResource,
		data: Row,
		{ user, instance, form, operation = 'create', stored = [], shownRows }: GuardedWrite,
	): Promise<void> {
		if (!this.active || !isRow(data) || !this.showsMasks(registered)) return;
		const masked = () => Object.keys(data).filter(name => findMaskedText(data[name]) !== undefined);
		if (masked().length === 0) return;
		this.dropRelatedMasks(data, this.metaOf(registered));

		if (form) {
			const accepted = { ...data };
			SchemaValidator.dropLockedFields(form, accepted, operation, operation === 'edit' ? stored[0] : undefined);
			const names = new Set(SchemaValidator.getAllowedFields(form));
			for (const name of masked()) if (!names.has(name) || !(name in accepted)) delete data[name];
		}

		// What the user was shown. Loaded only here: a write without a mask costs nothing
		const sent = masked();
		const rows =
			sent.length > 0 && stored.length > 0 ? this.rows(registered, await shownRows!()).filter(isRow) : [];
		const visible =
			rows.length > 0
				? await fieldsShownTo(this.panel, registered, instance, user, { extraFields: true })
				: new Set();
		const isVisible = (name: string) => {
			const field = this.fieldFor(registered, name);
			return (field === undefined ? [name] : this.namesFor(registered, field)).some(n => visible.has(n));
		};
		// Compared with what was shown, never with the stored value: a guess must not tell anything
		const isUnchanged = (name: string) =>
			this.fieldFor(registered, name) !== undefined && rows.some(row => row[name] === data[name]);
		for (const name of sent) if (isVisible(name) && isUnchanged(name)) delete data[name];

		const taken = form ? SchemaValidator.takenValues(form, data) : data;
		for (const name of masked()) {
			const text = findMaskedText(taken[name]);
			if (text === undefined) continue;
			// Dots of its own, in a field that is not masked
			const holds = (record: Row) => holdsText(record[name], text);
			if (isVisible(name) && rows.some(holds) && stored.some(holds)) continue;
			throw new ValidationError({
				message: formatValidationMessage('validation.masked', { label: name }),
				field: name,
				rule: 'masked',
				messageKey: 'validation.masked',
				params: { label: name },
			});
		}
	}

	/** The related records in `data` without their masks (those sent with their key). */
	private dropRelatedMasks(data: Row, meta: EntityMetadata | undefined): void {
		for (const property of this.nestedProperties(meta)) {
			for (const name of new Set([property.name, property.serializedName])) {
				if (!name || typeof data[name] !== 'object' || data[name] === null) continue;
				for (const target of this.targetsOf(property)) data[name] = this.withoutMasks(data[name], target);
			}
		}
	}

	private withoutMasks(value: unknown, meta: EntityMetadata): unknown {
		if (Array.isArray(value)) return value.map(item => this.withoutMasks(item, meta));
		// Without a key it is a new record, whose mask would be saved
		if (!isRow(value) || !['id', '_id', ...meta.primaryKeys].some(key => value[key] != null)) return value;
		const copy: Row = { ...value };
		for (const field of this.index.entities.get(meta)?.keys() ?? []) {
			for (const name of this.rowNames(meta, field)) if (looksMasked(copy[name])) delete copy[name];
		}
		this.dropRelatedMasks(copy, meta);
		return copy;
	}

	/** How a resource reveals a field: only what the resource itself declares. */
	revealOf(registered: RegisteredResource, field: string): ResolvedReveal | undefined {
		if (!this.masksOf(registered).has(field)) return undefined;
		return declaredMasks(registered.resourceClass).get(field)?.reveal;
	}

	/** The form to fill in before a reveal, with this request's select options; undefined: none. */
	async revealForm(reveal: ResolvedReveal, context: OptionsContext): Promise<SerializedForm | undefined> {
		const builder = reveal.form?.();
		return builder && resolveFormOptions(builder, builder.toJSON(), context);
	}

	/** Whether the user may reveal a field (signed in, and the panel's action access allows it). */
	async mayReveal(registered: RegisteredResource, field: string, user: AuthUser | undefined): Promise<boolean> {
		if (!user || !this.panel.getAuthService() || !this.revealOf(registered, field)) return false;
		const check = this.panel.hooks.actionAccessCheck;
		return !check || (await check(revealActionName(field), registered.resourceClass.getSlug(), user)) === true;
	}

	/**
	 * Tell the admin page which columns or fields are masked: `masked: true`, or
	 * `masked: { reveal: { ttl, form } }` when this user may reveal the value (`form`: what they
	 * fill in first).
	 */
	async describe(registered: RegisteredResource, schema: any, context: OptionsContext): Promise<any> {
		const masks = this.active ? this.masksOf(registered) : undefined;
		if (!masks?.size || !schema) return schema;
		const names = new Map<string, NonNullable<SerializedComponent['masked']>>();
		const meta = this.metaOf(registered);
		for (const field of masks.keys()) {
			const reveal = (await this.mayReveal(registered, field, context.user)) && this.revealOf(registered, field);
			const form = reveal ? await this.revealForm(reveal, context) : undefined;
			const masked = reveal ? { reveal: { ttl: reveal.ttlSeconds, ...(form ? { form } : {}) } } : (true as const);
			for (const name of this.rowNames(meta, field)) names.set(name, masked);
		}
		const mark = (item: any) => (names.has(item?.name) ? { ...item, masked: names.get(item.name) } : item);
		if (Array.isArray(schema.columns)) return { ...schema, columns: schema.columns.map(mark) };
		if (!Array.isArray(schema.components)) return schema;
		// Fields inside sections, groups and tabs; a Repeater's rows are their own scope
		const visit = (component: any): any => {
			const next = component?.isLayout === true ? component : mark(component);
			if (next?.childScope === 'array' || !Array.isArray(next?.schema)) return next;
			return { ...next, schema: next.schema.map(visit) };
		};
		return { ...schema, components: schema.components.map(visit) };
	}

	/**
	 * Check every `maskedFields` before the panel serves anything: a mistake here would show
	 * the value. Throws naming the resource, the field and the fix.
	 */
	assertConfiguration(): void {
		for (const registered of this.panel.getResources().values()) {
			for (const [field, mask] of Object.entries(registered.resourceClass.maskedFields ?? {})) {
				this.assertField(registered, field, mask);
			}
		}
		this.reset();
		if (!this.active) return; // also refuses two different masks of one property
		for (const registered of this.panel.getResources().values()) this.assertResource(registered);
		this.assertSerializers();
	}

	// ------------------------------------------------------------------------
	// Internals
	// ------------------------------------------------------------------------

	private get index(): MaskIndex {
		return (this.cached ??= this.build());
	}

	private build(): MaskIndex {
		const resources = [...this.panel.getResources().values()];
		const index: MaskIndex = {
			active: resources.some(r => declaredMasks(r.resourceClass).size > 0),
			entities: new Map(),
			resources: new Map(),
			families: new Map(),
			names: new Map(),
			nested: new Map(),
		};
		if (!index.active) return index;

		const owners = new Map<string, string>();
		const declare = (meta: EntityMetadata, field: string, mask: FieldMask, slug: string) => {
			const masks = index.entities.get(meta) ?? new Map<string, FieldMask>();
			const existing = masks.get(field);
			if (existing && !existing.sameAs(mask)) {
				throw new Error(
					`[kratosjs] Resources "${owners.get(`${meta.className}.${field}`)}" and "${slug}" mask "${field}" of ${meta.className} in different ways: use one mask (a mask belongs to the entity).`,
				);
			}
			masks.set(field, existing ?? mask);
			owners.set(`${meta.className}.${field}`, slug);
			index.entities.set(meta, masks);
		};
		for (const registered of resources) {
			const meta = this.metaOf(registered);
			if (!meta) continue;
			for (const [field, mask] of declaredMasks(registered.resourceClass)) {
				for (const related of this.computeFamily(meta)) {
					declare(related, field, mask, registered.resourceClass.getSlug());
				}
			}
		}
		for (const registered of resources) {
			const meta = this.metaOf(registered);
			const masks = new Map(meta ? index.entities.get(meta) : declaredMasks(registered.resourceClass));
			for (const [field, mask] of Object.entries(registered.resourceClass.maskedFields ?? {})) {
				if (mask === false) masks.delete(field);
			}
			index.resources.set(registered, masks);
		}
		return index;
	}

	private masksOf(registered: RegisteredResource): Masks {
		return this.index.resources.get(registered) ?? NO_MASKS;
	}

	/** The ORM's metadata of a resource's entity (undefined without an ORM or an entity). */
	private metaOf(registered: RegisteredResource): EntityMetadata | undefined {
		const entity = registered.resourceClass.getEntity();
		if (!entity) return undefined;
		try {
			return this.panel.getOrm().getMetadata().find(entity) as EntityMetadata | undefined;
		} catch {
			return undefined;
		}
	}

	private allMetadata(): EntityMetadata[] {
		try {
			return [...this.panel.getOrm().getMetadata().getAll().values()] as EntityMetadata[];
		} catch {
			return [];
		}
	}

	/** An entity with the entities it extends and those that extend it (one row can be any of them). */
	private familyOf(meta: EntityMetadata): EntityMetadata[] {
		return cachedIn(this.index.families, meta, () => this.computeFamily(meta));
	}

	private computeFamily(meta: EntityMetadata): EntityMetadata[] {
		const metadata = this.panel.getOrm().getMetadata();
		const ancestors = (start: EntityMetadata): EntityMetadata[] => {
			const out: EntityMetadata[] = [];
			let current: EntityMetadata | undefined = start;
			while (current && !out.includes(current)) {
				out.push(current);
				current = current.extends
					? (metadata.find(current.extends as never) as EntityMetadata | undefined)
					: undefined;
			}
			return out;
		};
		const own = ancestors(meta);
		return this.allMetadata().filter(other => own.includes(other) || ancestors(other).includes(meta));
	}

	/**
	 * The names a property goes by: its own, the ORM's `serializedName` and its column (which a
	 * table's grouping, filters and search accept as well), unless another property has that name.
	 */
	private rowNames(meta: EntityMetadata | undefined, field: string): string[] {
		if (!meta) return [field];
		const perField = cachedIn(this.index.names, meta, () => new Map<string, string[]>());
		return cachedIn(perField, field, () => {
			const names = new Set([field]);
			for (const related of this.familyOf(meta)) {
				const property = related.properties[field] as EntityProperty | undefined;
				if (property?.serializedName) names.add(property.serializedName);
				for (const column of property?.fieldNames ?? []) if (!related.properties[column]) names.add(column);
			}
			return [...names];
		});
	}

	private maskValue(value: unknown, meta: EntityMetadata | undefined, masks: Masks, seen: Seen): unknown {
		if (Array.isArray(value)) return value.map(item => this.maskValue(item, meta, masks, seen));
		if (!isRow(value)) return value;
		const copies = cachedIn(seen, masks, () => new Map<object, unknown>());
		if (copies.has(value)) return copies.get(value);
		const plain = toPlain(value);
		if (plain !== value) {
			const masked = this.maskValue(plain, meta, masks, seen);
			copies.set(value, masked);
			return masked;
		}
		const copy: Row = { ...value };
		copies.set(value, copy);
		// A record a hook attached under any name is masked as what it is
		for (const [name, item] of Object.entries(copy)) copy[name] = this.maskAttached(item, seen);
		for (const [field, mask] of masks) {
			for (const name of this.rowNames(meta, field)) if (name in copy) copy[name] = mask.apply(copy[name]);
		}
		for (const property of this.nestedProperties(meta)) {
			for (const name of new Set([property.name, property.serializedName])) {
				if (!name || typeof copy[name] !== 'object' || copy[name] === null) continue;
				for (const target of this.targetsOf(property)) {
					copy[name] = this.maskValue(copy[name], target, this.index.entities.get(target) ?? NO_MASKS, seen);
				}
			}
		}
		return copy;
	}

	/** The ORM's entities in a value (one, a list or a collection of them) as masked plain records. */
	private maskAttached(value: unknown, seen: Seen): unknown {
		if (typeof value !== 'object' || value === null) return value;
		if (Array.isArray(value) || Utils.isCollection(value)) {
			const items = Array.isArray(value) ? value : [...(value as Iterable<unknown>)];
			const masked = items.map(item => this.maskAttached(item, seen));
			return Array.isArray(value) && masked.every((item, i) => item === items[i]) ? value : masked;
		}
		if (!Utils.isEntity(value, true)) return value;
		const entity = Reference.unwrapReference(value as object) as { __meta: EntityMetadata };
		const target = this.metadataOf(entity.__meta.class) ?? entity.__meta;
		return this.maskValue(entity, target, this.index.entities.get(target) ?? NO_MASKS, seen);
	}

	/** The properties of an entity (and its family) that hold other records or embedded objects. */
	private nestedProperties(meta: EntityMetadata | undefined): EntityProperty[] {
		if (!meta) return [];
		return cachedIn(this.index.nested, meta, () =>
			this.familyOf(meta).flatMap(related =>
				(Object.values(related.properties) as EntityProperty[]).filter(
					property => this.targetsOf(property).length > 0,
				),
			),
		);
	}

	/** The entities a property's value can be (none for a plain value). */
	private targetsOf(property: EntityProperty): EntityMetadata[] {
		const targets = property.polymorphTargets?.length
			? property.polymorphTargets
			: property.targetMeta
				? [property.targetMeta]
				: [];
		if (targets.length === 0) return targets;
		// `targetMeta` can be another copy than the one the ORM's storage gives for the same
		// entity: the masks are kept by the storage's
		return targets.map(target => this.metadataOf(target.class) ?? target);
	}

	/** The metadata the ORM's storage has for an entity class. */
	private metadataOf(entity: unknown): EntityMetadata | undefined {
		return this.panel
			.getOrm()
			.getMetadata()
			.find(entity as never) as EntityMetadata | undefined;
	}

	/** The mask at the end of a path (`a`, `a.b`, `a->b`), if any. */
	private maskAt(registered: RegisteredResource, path: unknown): FieldMask | undefined {
		if (!this.active || typeof path !== 'string' || path === '') return undefined;
		const own = this.masksOf(registered);
		const meta = this.metaOf(registered);
		if (!meta) return own.get(path);
		const parts = path.split(/->|\./).filter(Boolean);
		let metas: EntityMetadata[] = [meta];
		let masksFor = (_: EntityMetadata): Masks => own;
		for (const [position, part] of parts.entries()) {
			for (const current of metas) {
				for (const [field, mask] of masksFor(current)) {
					if (this.rowNames(current, field).includes(part)) return mask;
				}
			}
			if (position === parts.length - 1) return undefined;
			metas = metas.flatMap(current =>
				this.nestedProperties(current)
					.filter(
						property =>
							property.name === part ||
							property.serializedName === part ||
							property.fieldNames?.includes(part),
					)
					.flatMap(property => this.targetsOf(property)),
			);
			if (metas.length === 0) return undefined;
			masksFor = current => this.index.entities.get(current) ?? NO_MASKS;
		}
		return undefined;
	}

	/** Whether a resource's answers can hold masks: its own, or a directly related record's. */
	private showsMasks(registered: RegisteredResource): boolean {
		if (this.masksOf(registered).size > 0) return true;
		return this.nestedProperties(this.metaOf(registered)).some(property =>
			this.targetsOf(property).some(target => (this.index.entities.get(target)?.size ?? 0) > 0),
		);
	}

	private assertField(registered: RegisteredResource, field: string, mask: unknown): void {
		const where = `Resource "${registered.resourceClass.getSlug()}": maskedFields.${field}`;
		if (mask !== false && !(mask instanceof FieldMask)) {
			throw new Error(`[kratosjs] ${where} must be a mask (mask.email(), mask.last(4), …) or false.`);
		}
		const meta = this.metaOf(registered);
		const property = meta?.properties[field] as EntityProperty | undefined;
		if (!meta) return;
		if (!property) throw new Error(`[kratosjs] ${where} is not a property of ${meta.className}.`);
		if (property.primary) throw new Error(`[kratosjs] ${where} is the primary key, which the page needs.`);
		const type = String(property.type ?? '').toLowerCase();
		const runtime = String((property as { runtimeType?: string }).runtimeType ?? '').toLowerCase();
		if (
			property.kind !== 'scalar' ||
			property.array ||
			/^(json|jsonb|jsontype|object|array|\w*arraytype|blob|blobtype)$/.test(type) ||
			['object', 'array', 'buffer', 'uint8array'].includes(runtime) ||
			type.endsWith('[]')
		) {
			throw new Error(
				`[kratosjs] ${where} must be a plain value (text, number, date): a relation, an embedded object, a list or JSON cannot be masked as a whole.`,
			);
		}
	}

	/** The form of a reveal must ask for something, and only for what fits in an audit row. */
	private assertRevealForm(where: string, reveal: ResolvedReveal): void {
		if (!reveal.form) return;
		let form: FormBuilder;
		try {
			form = reveal.form();
		} catch {
			return; // needs a request
		}
		if (typeof (form as { toJSON?: unknown } | undefined)?.toJSON !== 'function') {
			throw new Error(`[kratosjs] ${where}: reveal.form must be a FormBuilder, or a function that returns one.`);
		}
		const { components } = form.toJSON();
		if (SchemaValidator.getAllowedFields({ components } as SerializedForm).length === 0) {
			throw new Error(`[kratosjs] ${where}: reveal.form has no field to fill in.`);
		}
		for (const component of components) {
			traverseComponent(component, node => {
				if (['fileUpload', 'richEditor'].includes(node.type)) {
					throw new Error(
						`[kratosjs] ${where}: reveal.form can't have a ${node.type} field ("${node.name}").`,
					);
				}
			});
		}
	}

	private assertResource(registered: RegisteredResource): void {
		const slug = registered.resourceClass.getSlug();
		const fields = this.fieldsOf(registered);
		for (const field of fields) {
			const reveal = this.revealOf(registered, field);
			if (reveal) this.assertRevealForm(`Resource "${slug}": maskedFields.${field}`, reveal);
			if (reveal && !registered.hooks?.onReveal?.length) {
				throw new Error(
					`[kratosjs] Resource "${slug}" lets users reveal "${field}" but nothing records it: add an onReveal hook, or the logging plugin with 'reveal' among its operations.`,
				);
			}
		}

		// The static form and table: an early, clear error. The same rules hold per request
		const built = <T>(build: () => T): T | undefined => {
			try {
				return build();
			} catch {
				return undefined; // it needs a request's data: its rules hold when it runs
			}
		};
		const form = built(() => registered.resourceClass.form().toJSON());
		const view = built(() => registered.resourceClass.view?.().toJSON());
		const table: any = built(() => registered.resourceClass.table().toJSON());
		const names = this.rowNamesOf(registered);
		const relations = this.nestedProperties(this.metaOf(registered));
		for (const component of [...(form?.components ?? []), ...(view?.components ?? [])] as SerializedComponent[]) {
			const own: string[] = [];
			collectFieldNames(component, own);
			traverseComponent(component, node => {
				if (!node.name || !own.includes(node.name)) return;
				// The rows of a Repeater are saved as they are sent: a masked field in them would be lost
				if (isArrayScope(node)) {
					const fields: string[] = [];
					for (const child of getChildComponents(node)) collectFieldNames(child, fields);
					const masked = relations
						.filter(property => property.name === node.name)
						.flatMap(property => this.targetsOf(property))
						.flatMap(target =>
							[...(this.index.entities.get(target)?.keys() ?? [])].flatMap(f => this.rowNames(target, f)),
						)
						.find(name => fields.includes(name));
					if (masked) {
						throw new Error(
							`[kratosjs] Resource "${slug}": the Repeater "${node.name}" edits "${masked}", which is masked (maskedFields): saving its rows would lose the value. Leave the field out, or edit those records in their own resource.`,
						);
					}
				}
				if (!names.has(node.name)) return;
				if (['fileUpload', 'repeater', 'richEditor'].includes(node.type)) {
					throw new Error(
						`[kratosjs] Resource "${slug}": the ${node.type} field "${node.name}" cannot be masked.`,
					);
				}
			});
		}
		this.assertGrouping(registered, table?.grouping);
		const conflict = (what: string, field: string, fix: string) => {
			throw new Error(
				`[kratosjs] Resource "${slug}": ${what} "${field}" uses a masked field (maskedFields), which would let a user find out the value. ${fix}`,
			);
		};
		for (const column of (table?.columns ?? []) as any[]) {
			if (names.has(column.name) && EDITABLE_COLUMNS.has(column.type)) {
				conflict('the editable column', column.name, 'Use a TextColumn and edit it in the form.');
			}
			if (
				column.sortable &&
				(this.isMasked(registered, column.name) || this.isMasked(registered, column.sortColumn))
			) {
				conflict('the sortable column', column.name, 'Remove sortable().');
			}
			if (column.searchable) {
				const searched: string[] = column.searchColumns?.length ? column.searchColumns : [column.name];
				if (this.searchable(registered, searched).fields.length < searched.length) {
					conflict(
						'the searchable column',
						column.name,
						"Remove searchable(), or allow a search for the whole value with { search: 'exact' } on the mask.",
					);
				}
			}
		}
		for (const filter of (table?.filters ?? []) as any[]) {
			if (this.isMasked(registered, filter?.name)) conflict('the filter', filter.name, 'Remove it.');
			for (const constraint of filter?.constraints ?? []) {
				if (this.isMasked(registered, constraint?.name))
					conflict('the constraint', constraint.name, 'Remove it.');
			}
		}
		if (this.isMasked(registered, table?.defaultSort?.column)) {
			conflict('defaultSort', table.defaultSort.column, 'Sort by another field.');
		}

		// A relation keyed by a masked value would show it as the child's foreign key
		for (const relation of registered.resourceClass.getRelations()) {
			const related = this.panel.getResource(relation.resourceSlug);
			if (
				this.isMasked(registered, relation.localKey ?? 'id') ||
				(related && this.isMasked(related, relation.foreignKey))
			) {
				conflict('the relation', relation.name, 'Key it by another field.');
			}
		}
	}

	/** A relation with its own serializer sends whatever that returns: the mask cannot reach into it. */
	private assertSerializers(): void {
		for (const meta of this.allMetadata()) {
			for (const property of Object.values(meta.properties) as EntityProperty[]) {
				if (!property.serializer) continue;
				const target = this.targetsOf(property).find(t => (this.index.entities.get(t)?.size ?? 0) > 0);
				if (target) {
					throw new Error(
						`[kratosjs] ${meta.className}.${property.name} has its own serializer and holds ${target.className} records, which have masked fields: remove the serializer.`,
					);
				}
			}
		}
	}
}

/** The name the action-access hook is asked for before a reveal (a permission of its own). */
export const revealActionName = (field: string): string => `reveal:${field}`;

function cachedIn<K, V>(cache: Map<K, V>, key: K, compute: () => V): V {
	let value = cache.get(key);
	if (value === undefined) {
		value = compute();
		cache.set(key, value);
	}
	return value;
}

/** The first text in a submitted value (nested objects and lists included) that holds a mask. */
function findMaskedText(value: unknown): string | undefined {
	if (looksMasked(value)) return value;
	if (typeof value !== 'object' || value === null || value instanceof Date) return undefined;
	for (const item of Object.values(value)) {
		const found = findMaskedText(item);
		if (found !== undefined) return found;
	}
	return undefined;
}

/** Whether a stored value is, or holds somewhere, exactly this text. */
function holdsText(value: unknown, text: string): boolean {
	if (value === text) return true;
	if (typeof value !== 'object' || value === null || value instanceof Date) return false;
	return Object.values(value).some(item => holdsText(item, text));
}
