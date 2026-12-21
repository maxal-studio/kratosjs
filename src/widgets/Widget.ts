import type { EntityManager, EntityName } from '@mikro-orm/core';
import type { AuthUser } from '../auth/types';

/** What a widget's colour function receives besides the value. */
export interface WidgetColorContext {
	/** The widget's name */
	name: string;
	/** The signed-in user */
	user?: AuthUser;
}

/** A widget colour: fixed, or computed on the server from the widget's data. */
export type WidgetColor<TData = any> = string | ((value: TData, context: WidgetColorContext) => string | undefined);

export interface SerializedWidget {
	type: 'stats' | 'chart' | string;
	name: string;
	label?: string;
	icon?: string;
	color?: string;
	[key: string]: any;
}

/**
 * Base Widget class for table widgets
 * @template TData The type of data this widget expects from its render function
 */
export abstract class Widget<TData = any> {
	protected _name: string;
	protected _label?: string;
	protected _icon?: string;
	protected _color?: WidgetColor<TData>;
	protected abstract widgetType: 'stats' | 'chart' | string;

	constructor(name: string) {
		this._name = name;
	}

	/**
	 * Set widget label
	 */
	label(label: string): this {
		this._label = label;
		return this;
	}

	/**
	 * Set widget icon (Lucide icon name)
	 */
	icon(icon: string): this {
		this._icon = icon;
		return this;
	}

	/**
	 * Set the widget's colour: a fixed value, or a function of the widget's data resolved
	 * on the server with the data (`(value, { name, user }) => colour`). The client uses it
	 * as a CSS class name on the widget (e.g. `text-red-600`).
	 * @example StatsWidget.make('pending').color(value => (value > 0 ? 'text-red-600' : 'text-green-600'))
	 */
	color(color: WidgetColor<TData>): this {
		this._color = color;
		return this;
	}

	/** The colour for this data (a colour function runs; one that throws gives no colour). */
	resolveColor(value: TData, context: WidgetColorContext): string | undefined {
		if (typeof this._color !== 'function') return this._color;
		try {
			const color = this._color(value, context);
			return typeof color === 'string' ? color : undefined;
		} catch {
			return undefined;
		}
	}

	/**
	 * Get widget name
	 */
	getName(): string {
		return this._name;
	}

	/**
	 * Execute the render function to calculate widget data
	 * This function will be called by the backend to calculate widget data
	 * @param em The MikroORM EntityManager (request-scoped)
	 * @param entity The entity of the resource the widget belongs to
	 * @returns The widget data in the format expected by this widget type
	 */
	abstract execute(em: EntityManager, entity: EntityName<any>): Promise<TData>;

	/**
	 * Serialize widget to JSON
	 */
	toJSON(): SerializedWidget {
		return {
			type: this.widgetType,
			name: this._name,
			label: this._label,
			icon: this._icon,
			// A colour function is resolved with the data (widgets and page answers)
			color: typeof this._color === 'string' ? this._color : undefined,
		};
	}
}
