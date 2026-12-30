import type { EntityMetadata, EntityProperty } from '@mikro-orm/core';
import { ConflictError } from '../../http/HttpError';
import { ValidationError } from '../../resource/types';
import { formatValidationMessage } from '../../validation/messages';
import { t } from '../../i18n/serverT';
import { keyPartsOf, keyTuple, splitKeyParts } from './recordKeys';

/**
 * Forms send text: `""` for a field left empty, `"7"` for a number. This turns such a value into
 * what the property's column holds, and says why when it cannot. SQLite stores any text in any
 * column, PostgreSQL answers with an error that reaches the client as a 500 (Gamnoid #68).
 */

type Kind =
	| 'number'
	| 'bigint'
	| 'decimal'
	| 'instant'
	| 'day'
	| 'time'
	| 'uuid'
	| 'boolean'
	| 'choice'
	| 'list'
	| 'relation'
	| 'text'
	| 'other';

/** A reason a value is refused: the message's key, with its parameter. */
interface Refusal {
	messageKey: string;
	param?: number;
	/** The property inside the value (a nested row, an embedded object) that is refused */
	field?: string;
}

type Converted = { value: any } | Refusal;

export interface ColumnContext {
	operation: 'create' | 'update';
	/** The database: some check a value more strictly than others. */
	dialect: string | undefined;
	/** For the ORM: a `bigint` property gets a BigInt (which JSON cannot hold, so hooks get its text). */
	native?: boolean;
}

const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const DAY = /^\d{4}-\d{2}-\d{2}/;
const TIME = /^\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?([+-]\d{2}(:?\d{2})?|Z)?$/i;
const UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
const OBJECT_ID = /^[0-9a-f]{24}$/i;

const INT_LIMITS: Record<string, number> = {
	smallint: 32_767,
	int: 2_147_483_647,
	integer: 2_147_483_647,
	serial: 2_147_483_647,
};

function kindOf(prop: any): Kind {
	if (prop.targetMeta && (prop.kind === 'm:1' || (prop.kind === '1:1' && prop.owner !== false))) return 'relation';
	if (prop.kind !== 'scalar') return 'other';
	const type = String(prop.type ?? '').toLowerCase();
	if (prop.array || type === 'arraytype' || type.endsWith('[]')) return 'list';
	if (prop.enum && Array.isArray(prop.items)) return 'choice';
	if (prop.runtimeType === 'bigint' || type.startsWith('bigint')) return 'bigint';
	if (type.startsWith('decimal') || type === 'numeric') return 'decimal';
	if (prop.runtimeType === 'number') return 'number';
	if (prop.runtimeType === 'Date') return 'instant';
	if (type === 'date' || type === 'datetype') return 'day';
	if (type === 'time' || type === 'timetype') return 'time';
	if (type === 'uuid' || type === 'uuidtype') return 'uuid';
	if (prop.runtimeType === 'boolean') return 'boolean';
	return prop.runtimeType === 'string' ? 'text' : 'other';
}

/** Whether the database or the entity gives the property a value when none is sent. */
const hasDefault = (prop: any): boolean =>
	prop.default !== undefined ||
	prop.defaultRaw !== undefined ||
	prop.onCreate !== undefined ||
	prop.autoincrement === true ||
	prop.generated !== undefined;

const isBlank = (value: unknown): value is string => typeof value === 'string' && value.trim() === '';

const isPlainObject = (value: unknown): value is Record<string, any> =>
	value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;

/** A related record's key, as the relation holds it. */
function convertKey(target: EntityMetadata, value: any, context: ColumnContext): Converted {
	const invalid = { messageKey: 'validation.invalid_option' };
	const parts = keyPartsOf(target);
	if (parts.length > 1) {
		const texts = splitKeyParts(value, parts.length);
		if (!texts) return invalid;
		const values = parts.map(({ prop }, index) => convert(prop, kindOf(prop), texts[index], context));
		return values.every(part => 'value' in part)
			? {
					value: keyTuple(
						target,
						values.map(part => part.value),
					),
				}
			: invalid;
	}
	const { prop } = parts[0];
	if (String(prop.type).toLowerCase() === 'objectid') return OBJECT_ID.test(value) ? { value } : invalid;
	const converted = convert(prop, kindOf(prop), value, context);
	if ('messageKey' in converted) return invalid;
	const isWhole = INT_LIMITS[columnTypeOf(prop)] === undefined || Number.isInteger(converted.value);
	return isWhole ? converted : invalid;
}

/** The values of an embedded object, or of nested rows, each as its own column holds it. */
function convertNested(prop: any, value: any, context: ColumnContext): Converted {
	const meta: EntityMetadata = prop.targetMeta;
	const convertRow = (row: any, isListed: boolean): Converted => {
		if (!isPlainObject(row)) return { value: row };
		const isStored = (meta.primaryKeys as string[] | undefined)?.some(
			name => row[name] != null && !isBlank(row[name]),
		);
		const isNew = prop.kind === 'embedded' ? isListed : !isStored;
		const operation = isNew ? 'create' : prop.kind === 'embedded' ? context.operation : 'update';
		const result: Record<string, any> = {};
		for (const [name, item] of Object.entries(row)) {
			const property = (meta.properties as any)[name];
			const stored: Converted =
				property && item !== undefined
					? toColumnValue(property, item, { ...context, operation })
					: { value: item };
			if ('messageKey' in stored) return { ...stored, field: stored.field ?? name };
			if (stored.value !== USE_DEFAULT) result[name] = stored.value;
		}
		return { value: result };
	};
	if (!Array.isArray(value)) return convertRow(value, false);
	const rows = value.map(row => convertRow(row, true));
	return rows.find(row => 'messageKey' in row) ?? { value: rows.map(row => (row as { value: any }).value) };
}

const columnTypeOf = (prop: any): string => String(prop.columnTypes?.[0] ?? '').toLowerCase();

/** The value converted, or why the column cannot take it. */
function convert(prop: any, kind: Kind, value: any, context: ColumnContext): Converted {
	const { dialect } = context;
	const text = typeof value === 'string' ? value.trim() : undefined;
	const strict = dialect === 'postgresql';
	switch (kind) {
		case 'number': {
			const number = text === undefined ? value : Number(text);
			if (typeof number !== 'number') return { value };
			if (!Number.isFinite(number)) return { messageKey: 'validation.numeric' };
			const limit = INT_LIMITS[columnTypeOf(prop)];
			// (SQLite and MySQL take 1.5 in an integer column: one keeps it, one rounds)
			if (strict && limit !== undefined) {
				if (!Number.isInteger(number)) return { messageKey: 'validation.integer' };
				if (number > limit) return { messageKey: 'validation.max.number', param: limit };
				if (number < -limit - 1) return { messageKey: 'validation.min.number', param: -limit - 1 };
			}
			return { value: number };
		}
		case 'bigint': {
			const digits = typeof value === 'number' ? String(value) : text;
			if (digits === undefined) return { value };
			if (!/^[+-]?\d+$/.test(digits)) return { messageKey: 'validation.integer' };
			if (prop.runtimeType === 'number') return { value: Number(digits) };
			return { value: context.native && prop.runtimeType === 'bigint' ? BigInt(digits) : digits };
		}
		case 'decimal':
			if (typeof value === 'number') return { value: prop.runtimeType === 'string' ? String(value) : value };
			if (text === undefined) return { value };
			if (!DECIMAL.test(text)) return { messageKey: 'validation.numeric' };
			return { value: prop.runtimeType === 'number' ? Number(text) : text };
		case 'instant':
			if (text === undefined) return { value };
			return Number.isNaN(new Date(text).getTime()) ? { messageKey: 'validation.type.date' } : { value };
		case 'day':
			if (text === undefined) return { value };
			return DAY.test(text) && !Number.isNaN(new Date(text.slice(0, 10)).getTime())
				? { value }
				: { messageKey: 'validation.type.date' };
		case 'time':
			return text === undefined || TIME.test(text) ? { value } : { messageKey: 'validation.invalid' };
		case 'uuid':
			// (elsewhere the column is text, which an app may have put other keys in)
			return text === undefined || !strict || UUID.test(text) ? { value } : { messageKey: 'validation.uuid' };
		case 'boolean':
			if (text === 'true' || text === '1' || value === 1) return { value: true };
			if (text === 'false' || text === '0' || value === 0) return { value: false };
			return text === undefined ? { value } : { messageKey: 'validation.type.boolean' };
		case 'choice': {
			if (value === null || typeof value === 'object') return { value };
			const item = prop.items.find((choice: unknown) => String(choice) === String(value));
			return item === undefined ? { messageKey: 'validation.invalid_option' } : { value: item };
		}
		case 'list':
			return text === undefined ? { value } : { messageKey: 'validation.type.array' };
		case 'relation':
			if (text === undefined && typeof value !== 'number') return convertNested(prop, value, context);
			return convertKey(prop.targetMeta, text ?? value, context);
		case 'text': {
			// A relation's key may be a number that a text property holds
			if (typeof value === 'number' || typeof value?.toHexString === 'function') return { value: String(value) };
			const size = /^(?:var)?char(?:acter)?(?: varying)?\((\d+)\)$/i.exec(String(prop.columnTypes?.[0] ?? ''));
			const enforced = strict || dialect === 'mysql';
			if (enforced && size && typeof value === 'string' && [...value].length > Number(size[1])) {
				return { messageKey: 'validation.max.string', param: Number(size[1]) };
			}
			return { value };
		}
		default:
			return { value };
	}
}

/** Leave the property out of the write: the database's (or the entity's) default applies, if any. */
export const USE_DEFAULT = Symbol('use default');

/**
 * What the column holds for a submitted value: the value converted, `null` for a blank one,
 * {@link USE_DEFAULT} for a blank one in a new record whose column takes no `null`, or why it is
 * refused.
 */
export function toColumnValue(prop: EntityProperty, value: unknown, context: ColumnContext): Converted {
	const p = prop as any;
	const kind = kindOf(p);
	if (p.persist === false) return { value };
	if (p.kind !== 'scalar' && kind !== 'relation') {
		return p.targetMeta && value !== null && typeof value === 'object'
			? convertNested(p, value, context)
			: { value };
	}
	const isEmptyChoice = kind === 'choice' && p.items.includes('');
	// Empty text is text; in a unique column only one record could be left empty
	const keepsBlank = kind === 'other' || isEmptyChoice || (kind === 'text' && !(p.unique && p.nullable));
	if (value === null || (isBlank(value) && !keepsBlank)) {
		const isNew = context.operation === 'create';
		if (isNew && hasDefault(p) && (value !== null || !p.nullable)) return { value: USE_DEFAULT };
		if (p.nullable) return { value: null };
		if (value !== null && kind === 'list') return { value: [] };
		// The entity's own hooks may still fill it; the ORM refuses the new record if none does
		if (isNew) return { value: USE_DEFAULT };
		return { messageKey: 'validation.required' };
	}
	return convert(p, kind, value, context);
}

/** The refusal of a property's value as the client gets it: a 400 with the field's name. */
export function refuseValue(name: string, refusal: Refusal, cause?: unknown): ValidationError {
	const { messageKey, param, field = name } = refusal;
	const params = { label: field, ...(param !== undefined ? { param } : {}) };
	return new ValidationError({
		message: formatValidationMessage(messageKey, params),
		field,
		rule: messageKey.split('.')[1],
		messageKey,
		params,
		cause,
	});
}

/** The driver's error under the ORM's (or the error itself). */
function driverError(error: any, depth = 0): any {
	const inner = error?.previous ?? error?.cause;
	if (depth > 3 || !inner || typeof inner !== 'object') return error;
	return driverError({ ...inner, message: inner.message ?? error.message, name: error.name }, depth + 1);
}

/** The table (or collection) whose write failed, where the error tells it. */
function tableIn(error: any): string | undefined {
	if (error.table) return error.table;
	const statement = /^\s*(?:insert(?: ignore)? into|replace into|update) (?:[`"][^`"]+[`"]\.)?[`"]?([^`"\s(]+)/i;
	const inMessage = [
		/constraint failed: ([^\s.]+)\.\w/, // SQLite
		/collection: [^\s.]+\.(\S+) index:/, // MongoDB
		/constraint fails \(`[^`]+`\.`([^`]+)`/, // MySQL
		/for key '([^'.]+)\./,
	];
	const name = statement.exec(String(error.sql ?? ''))?.[1];
	return name ?? inMessage.map(pattern => pattern.exec(String(error.message ?? ''))?.[1]).find(Boolean);
}

/** The property a database error is about, by the column or index it names. */
function propertyIn(meta: EntityMetadata, error: any): string | undefined {
	const text = `${error.message ?? ''} ${error.detail ?? ''}`;
	const props = Object.values(meta.properties) as any[];
	const columnOf = (name: string) => props.find(prop => prop.fieldNames?.includes(name) || prop.name === name)?.name;
	const patterns = [
		/Key \("?([^",)]+)/,
		/in column "([^"]+)"/,
		/[Cc]olumn '([^']+)'/,
		/FOREIGN KEY \(`([^`]+)`/,
		/constraint failed: (?:[^\s.]+\.)?(\w+)/,
		/dup key: \{ "?([\w.]+)/,
	];
	for (const pattern of patterns) {
		const found = pattern.exec(text);
		if (found && columnOf(found[1])) return columnOf(found[1]);
	}
	if (error.column && columnOf(error.column)) return columnOf(error.column);
	const index = /for key '(?:[^'.]+\.)?([^']+)'/.exec(text)?.[1] ?? error.constraint;
	if (!index) return undefined;
	if (index === 'PRIMARY') return meta.primaryKeys[0];
	const nameOf = (columns: string[]) => `${meta.tableName}_${columns.join('_')}_unique`;
	for (const unique of (meta.uniques ?? []) as any[]) {
		const names: string[] = [unique.properties].flat();
		const columns = names.flatMap(name => (meta.properties as any)[name]?.fieldNames ?? [name]);
		if (index === unique.name || index === nameOf(columns)) return names[0];
	}
	return props.find(prop => prop.fieldNames?.some((name: string) => index === name || index === nameOf([name])))
		?.name;
}

/** The entity a table belongs to: this one, or one whose rows were saved inside this record. */
function entityOf(table: string, meta: EntityMetadata, saved: Record<string, any> = {}): EntityMetadata | undefined {
	if (table === meta.tableName || table === (meta as any).root?.tableName) return meta;
	const nested = (Object.values(meta.properties) as any[]).filter(prop => prop.targetMeta && saved[prop.name]);
	return nested.find(prop => prop.targetMeta.tableName === table)?.targetMeta;
}

/** The only relation that was saved with a record (SQLite does not say which one is wrong). */
function onlyRelationIn(meta: EntityMetadata, saved: Record<string, any> = {}): string | undefined {
	const isSet = (value: any) => (Array.isArray(value) ? value.length > 0 : value !== null && value !== undefined);
	const set = (Object.values(meta.properties) as any[]).filter(
		prop => prop.targetMeta && prop.kind !== 'embedded' && isSet(saved[prop.name]),
	);
	return set.length === 1 ? set[0].name : undefined;
}

/** Codes of "this value does not fit the column": too long, too large, no date, no number. */
const INVALID_DATA = new Set<unknown>([
	...['22001', '22003', '22007', '22008', '22P02'], // PostgreSQL
	...[1264, 1265, 1292, 1366, 1367, 1406], // MySQL and MariaDB
]);

/**
 * A failed write as the client gets it, when it was the submitted value's fault: a value that is
 * taken, a related record that is gone, a value the column cannot hold (400, with the field's
 * name where the database tells it); a record that others still point to (409). Any other error
 * is returned as it is, also one about a table that is not this entity's.
 *
 * `saved` is what the adapter itself was given to save. Without it (an app's own handler wrote),
 * only an error that names this entity's table is explained.
 */
export function explainWriteError(
	error: unknown,
	meta: EntityMetadata,
	operation: 'save' | 'delete',
	saved?: Record<string, any>,
): unknown {
	if (!error || typeof error !== 'object') return error;
	const name = (error as any).name ?? (error as any).constructor?.name;
	const driver = driverError(error);
	if (operation === 'delete') {
		return name === 'ForeignKeyConstraintViolationException'
			? new ConflictError(t('core:record.in_use'), { code: 'record_in_use', cause: error })
			: error;
	}
	// A required property without a value (the ORM's own check, before the query)
	const missing = /^Value for (\w+)\.(\w+) is required, '(?:undefined|null)' found/.exec(
		String((error as any).message),
	);
	if (missing && (saved || missing[1] === meta.className)) {
		return refuseValue(missing[2], { messageKey: 'validation.required' }, error);
	}

	const table = tableIn(driver);
	const about = table ? entityOf(table, meta, saved) : saved && meta;
	const joined = table && (Object.values(meta.properties) as any[]).find(prop => prop.pivotTable === table)?.name;
	if (!about && !joined) return error;
	const refuse = (field: string | undefined, messageKey: string, withoutField?: string): unknown => {
		if (field) return refuseValue(field, { messageKey }, error);
		if (!withoutField) return error;
		return new ValidationError({
			message: formatValidationMessage(withoutField, {}),
			rule: withoutField.split('.')[1],
			messageKey: withoutField,
			params: {},
			cause: error,
		});
	};
	const field = about && propertyIn(about, driver);
	switch (name) {
		case 'ForeignKeyConstraintViolationException':
			return refuse(joined ?? field ?? onlyRelationIn(meta, saved), 'validation.gone', 'validation.gone_record');
		case 'UniqueConstraintViolationException':
			return refuse(field, 'validation.unique', 'validation.duplicate');
		case 'NotNullConstraintViolationException':
			return refuse(field, 'validation.required');
	}
	const isInvalid = INVALID_DATA.has(driver.code) || INVALID_DATA.has(driver.errno);
	return isInvalid ? refuse(field, 'validation.invalid', 'validation.refused') : error;
}
