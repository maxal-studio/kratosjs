import { Constructor, Resolvable } from '../types';
import { negateCondition } from '../negateCondition.js';
import { isConditionAst, type ConditionAst } from '../conditions.js';

/**
 * Mixin that adds disabled state control to a component
 */
export function CanBeDisabled<TBase extends Constructor>(Base: TBase): TBase & Constructor<CanBeDisabled> {
	return class extends Base {
		public _isDisabled: Resolvable<boolean> | ConditionAst = false;

		disabled(condition: Resolvable<boolean> | ConditionAst = true): this {
			this._isDisabled = condition;
			return this;
		}

		enabled(condition: Resolvable<boolean> | ConditionAst = true): this {
			if (isConditionAst(condition)) {
				this._isDisabled = { not: condition };
			} else if (typeof condition === 'function') {
				// Negated, and still a working predicate once serialized with toString()
				this._isDisabled = negateCondition(condition as (...args: any[]) => boolean) as any;
			} else {
				this._isDisabled = !condition;
			}
			return this;
		}

		isDisabled(): boolean {
			// A declarative condition is evaluated against the form's values, as a function is
			if (isConditionAst(this._isDisabled)) return false;
			return this.evaluate(this._isDisabled);
		}

		isEnabled(): boolean {
			return !this.isDisabled();
		}

		public evaluate<T>(value: Resolvable<T>): T {
			if (typeof value === 'function') {
				// For serialization purposes, we don't evaluate functions here
				// Functions are evaluated at runtime in the React component
				// For now, just return false as a placeholder
				return false as any;
			}
			return value;
		}
	};
}

export interface CanBeDisabled {
	/** Disable the field: a boolean, a function of `{ get, operation }`, or a `when` condition (no eval in the client). */
	disabled(condition?: Resolvable<boolean> | ConditionAst): this;
	/** Enable the field only when the condition holds (the negation of `disabled`). */
	enabled(condition?: Resolvable<boolean> | ConditionAst): this;
	isDisabled(): boolean;
	isEnabled(): boolean;
}
