import { t } from '../../../i18n/serverT';
import { Filter } from './Filter';
import { Resolvable } from '../../types';

/**
 * Constraint for QueryBuilder
 */
export interface Constraint {
	name: string;
	label: string;
	dataType: 'text' | 'number' | 'date' | 'boolean' | 'select';
	operators: Operator[];
	settings?: any;
}

/**
 * Operator for QueryBuilder constraints
 */
export interface Operator {
	name: string;
	label: string;
	settings?: any;
}

/**
 * QueryBuilder rule structure
 */
export interface QueryBuilderRule {
	type?: string; // Optional - only needed for 'or' groups
	dataType?: 'text' | 'number' | 'date' | 'boolean' | 'select'; // data type for validation and query building
	data: {
		operator?: string;
		settings?: {
			field?: string;
			value?: any;
			[key: string]: any;
		};
		groups?: Array<{ rules: QueryBuilderRule[] }>;
	};
}

/**
 * QueryBuilder filter for complex nested conditions
 */
export class QueryBuilderFilter extends Filter {
	protected _constraints: Constraint[] = [];
	protected _constraintPickerColumns?: Record<string, number | null>;
	protected _constraintPickerWidth?: Resolvable<string>;

	/**
	 * Set the constraints available in the query builder
	 */
	constraints(constraints: Constraint[]): this {
		this._constraints = constraints;
		return this;
	}

	/**
	 * Set the number of columns for the constraint picker
	 */
	constraintPickerColumns(columns: number | Record<string, number | null>): this {
		if (typeof columns === 'number') {
			this._constraintPickerColumns = { lg: columns };
		} else {
			this._constraintPickerColumns = columns;
		}
		return this;
	}

	/**
	 * Set the width of the constraint picker
	 */
	constraintPickerWidth(width: Resolvable<string>): this {
		this._constraintPickerWidth = width;
		return this;
	}

	/**
	 * Get the constraints
	 */
	getConstraints(): Constraint[] {
		return this._constraints;
	}

	/**
	 * Get a specific constraint by name
	 */
	getConstraint(name: string): Constraint | undefined {
		return this._constraints.find(c => c.name === name);
	}

	/**
	 * Serialize to JSON
	 */
	toJSON(): any {
		return {
			...super.toJSON(),
			type: 'queryBuilder',
			constraints: this._constraints,
			constraintPickerColumns: this._constraintPickerColumns,
			constraintPickerWidth: this._constraintPickerWidth,
		};
	}

	/**
	 * Static factory method
	 */
	static make(name: string): QueryBuilderFilter {
		return new QueryBuilderFilter(name);
	}
}

/**
 * Helper to create common text field constraints
 */
export function textConstraint(name: string, label: string): Constraint {
	return {
		name,
		label,
		dataType: 'text',
		operators: [
			{ name: 'equals', label: t('core:operator.equals') },
			{ name: 'notEquals', label: t('core:operator.not_equals') },
			{ name: 'contains', label: t('core:operator.contains') },
			{ name: 'startsWith', label: t('core:operator.starts_with') },
			{ name: 'endsWith', label: t('core:operator.ends_with') },
			{ name: 'isNull', label: t('core:operator.is_empty') },
			{ name: 'isNotNull', label: t('core:operator.is_not_empty') },
		],
	};
}

/**
 * Helper to create common number field constraints
 */
export function numberConstraint(name: string, label: string): Constraint {
	return {
		name,
		label,
		dataType: 'number',
		operators: [
			{ name: 'equals', label: t('core:operator.equals') },
			{ name: 'notEquals', label: t('core:operator.not_equals') },
			{ name: 'greaterThan', label: t('core:operator.greater_than') },
			{ name: 'greaterThanOrEqual', label: t('core:operator.greater_than_or_equal') },
			{ name: 'lessThan', label: t('core:operator.less_than') },
			{ name: 'lessThanOrEqual', label: t('core:operator.less_than_or_equal') },
			{ name: 'between', label: t('core:operator.between') },
			{ name: 'notBetween', label: t('core:operator.not_between') },
			{ name: 'isNull', label: t('core:operator.is_empty') },
			{ name: 'isNotNull', label: t('core:operator.is_not_empty') },
		],
	};
}

/**
 * Helper to create common boolean field constraints
 */
export function booleanConstraint(name: string, label: string): Constraint {
	return {
		name,
		label,
		dataType: 'boolean',
		operators: [
			{ name: 'equals', label: t('core:operator.is') },
			{ name: 'notEquals', label: t('core:operator.is_not') },
		],
	};
}

/**
 * Helper to create common select/enum field constraints
 */
export function selectConstraint(name: string, label: string, options: Record<string, string>): Constraint {
	return {
		name,
		label,
		dataType: 'select',
		operators: [
			{ name: 'equals', label: t('core:operator.is') },
			{ name: 'notEquals', label: t('core:operator.is_not') },
			{ name: 'in', label: t('core:operator.any_of'), settings: { options } },
			{ name: 'notIn', label: t('core:operator.none_of'), settings: { options } },
		],
	};
}

/**
 * Helper to create common date field constraints
 */
export function dateConstraint(name: string, label: string): Constraint {
	return {
		name,
		label,
		dataType: 'date',
		operators: [
			{ name: 'equals', label: t('core:operator.is') },
			{ name: 'notEquals', label: t('core:operator.is_not') },
			{ name: 'before', label: t('core:operator.before') },
			{ name: 'after', label: t('core:operator.after') },
			{ name: 'between', label: t('core:operator.between') },
			{ name: 'isNull', label: t('core:operator.is_empty') },
			{ name: 'isNotNull', label: t('core:operator.is_not_empty') },
		],
	};
}
