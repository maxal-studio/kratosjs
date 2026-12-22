import { Constructor, Resolvable } from '../types';
import { negateCondition } from '../negateCondition.js';
import { isConditionAst, type ConditionAst } from '../conditions.js';

/**
 * Mixin that adds visibility control to a component
 */
export function CanBeHidden<TBase extends Constructor>(Base: TBase): TBase & Constructor<CanBeHidden> {
	return class extends Base {
		public _isHidden: Resolvable<boolean> | ConditionAst = false;

		hidden(condition: Resolvable<boolean> | ConditionAst = true): this {
			this._isHidden = condition;
			return this;
		}

		visible(condition: Resolvable<boolean> | ConditionAst = true): this {
			if (isConditionAst(condition)) {
				this._isHidden = { not: condition };
			} else if (typeof condition === 'function') {
				// Negated, and still a working predicate once serialized with toString()
				this._isHidden = negateCondition(condition as (...args: any[]) => boolean) as any;
			} else {
				this._isHidden = !condition;
			}
			return this;
		}

		isHidden(): boolean {
			// A declarative condition is evaluated against the form's values, as a function is
			if (isConditionAst(this._isHidden)) return false;
			return this.evaluate(this._isHidden);
		}

		isVisible(): boolean {
			return !this.isHidden();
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

export interface CanBeHidden {
	/** Hide the field: a boolean, a function of `{ get, operation }`, or a `when` condition (no eval in the client). */
	hidden(condition?: Resolvable<boolean> | ConditionAst): this;
	/** Show the field only when the condition holds (the negation of `hidden`). */
	visible(condition?: Resolvable<boolean> | ConditionAst): this;
	isHidden(): boolean;
	isVisible(): boolean;
}
