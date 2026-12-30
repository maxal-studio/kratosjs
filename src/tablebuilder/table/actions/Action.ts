import { SerializedAction } from '../../types';
import { FormBuilder, SerializedForm } from '../../../formbuilder';
import { makeConfigurable } from '../../../utils/configurable';
import type { AuthUser } from '../../../auth/types';
import { assertFreshAuthOptions, type FreshAuthOptions } from '../../../auth/freshAuth.js';
import { parseDuration } from '../../../auth/duration.js';
import type { ActionHandlerData, ActionResponse } from '../../../panel/types.js';

/** What an action's `visible` / `disabled` condition receives. */
export interface ActionConditionContext {
	/** The row the action is offered for (none for a header action) */
	record?: any;
	/** The signed-in user */
	user?: AuthUser;
}

/** A per-record, per-user condition: evaluated on the server, never sent to the browser. */
export type ActionCondition = boolean | ((context: ActionConditionContext) => boolean | Promise<boolean>);

/** The state of one action for one record. */
export interface ActionState {
	visible: boolean;
	disabled: boolean;
}

/**
 * An inline action handler (`Action.action(fn)`): core runs it when the resource's static
 * `actions()` has no handler of the action's name. It gets what a static handler gets
 * (`{ records, formData, user, request, em }`) and answers the same way.
 */
export type ActionHandler = (data: ActionHandlerData) => Promise<ActionResponse | void>;
/** A synchronous inline handler (same data; its return value is the answer, nothing is a success). */
export type ActionCallback = (data: ActionHandlerData) => ActionResponse | void | Promise<ActionResponse | void>;

/**
 * Base Action class
 */
export class Action {
	protected _name: string;
	protected _label?: string;
	protected _icon?: string;
	protected _color?: string;
	protected _requiresConfirmation: boolean = false;
	protected _modalHeading?: string;
	protected _modalDescription?: string;
	protected _actionCallback?: ActionCallback;
	protected _handler?: ActionHandler;
	protected _formBuilder?: FormBuilder;
	protected _submitLabel?: string;
	protected _export?: string;
	protected _visible?: ActionCondition;
	protected _disabled?: ActionCondition;
	protected _writes: boolean = false;
	protected _freshAuth?: FreshAuthOptions;

	constructor(name: string) {
		this._name = name;
	}

	static make(name: string): Action {
		return new Action(name);
	}

	/**
	 * Set action label
	 */
	label(label: string): this {
		this._label = label;
		return this;
	}

	/**
	 * Set action icon
	 */
	icon(icon: string): this {
		this._icon = icon;
		return this;
	}

	/**
	 * Colour of the action's text: `danger`, `warning`, `success`, `primary` or `gray`, readable in
	 * the light and the dark theme. CSS classes work too (`text-red-700 dark:text-red-400`).
	 */
	color(color: string): this {
		this._color = color;
		return this;
	}

	/**
	 * Require confirmation before executing
	 */
	requiresConfirmation(condition: boolean = true): this {
		this._requiresConfirmation = condition;
		return this;
	}

	/**
	 * Set confirmation modal heading
	 */
	modalHeading(heading: string): this {
		this._modalHeading = heading;
		this._requiresConfirmation = true;
		return this;
	}

	/**
	 * Set confirmation modal description
	 */
	modalDescription(description: string): this {
		this._modalDescription = description;
		this._requiresConfirmation = true;
		return this;
	}

	/**
	 * Set form schema for the action
	 */
	form(formBuilder: FormBuilder): this {
		this._formBuilder = formBuilder;
		return this;
	}

	/**
	 * Text of the button that sends the action's form. Default: the action's label.
	 * @example Action.make('close').label('Close payouts…').submitLabel('Close now')
	 */
	submitLabel(label: string): this {
		this._submitLabel = label;
		return this;
	}

	getSubmitLabel(): string | undefined {
		return this._submitLabel;
	}

	/**
	 * Show the action only where the condition holds, per record and per user. The
	 * condition runs on the server: for every row of a list answer and for the record of a
	 * record answer (the client hides the action there), and again when the action runs
	 * (403 when it does not hold for a target record). A header action has no record.
	 * @example Action.make('approve').visible(({ record, user }) => record.requestedBy !== user?.id)
	 */
	visible(condition: ActionCondition = true): this {
		this._visible = condition;
		return this;
	}

	/** Hide the action where the condition holds (the opposite of {@link visible}). */
	hidden(condition: ActionCondition = true): this {
		this._visible = typeof condition === 'function' ? async context => !(await condition(context)) : !condition;
		return this;
	}

	/**
	 * Show the action greyed out where the condition holds, per record and per user;
	 * evaluated and enforced on the server like {@link visible}.
	 * @example Action.make('reopen').disabled(({ record }) => record.status !== 'closed')
	 */
	disabled(condition: ActionCondition = true): this {
		this._disabled = condition;
		return this;
	}

	/**
	 * Declare that the action changes records: running it then needs `canEdit` on the
	 * resource, as well as `canView` (the default for actions).
	 */
	writes(condition: boolean = true): this {
		this._writes = condition;
		return this;
	}

	isWriting(): boolean {
		return this._writes;
	}

	/**
	 * Running the action needs a recent sign-in or confirmation (`POST /auth/confirm`): 403
	 * `fresh_auth_required` otherwise, and the admin asks the user to confirm, then retries.
	 * @example Action.make('wipe').requireFreshAuth({ within: '5m' })
	 */
	requireFreshAuth(options: FreshAuthOptions = {}): this {
		assertFreshAuthOptions(options);
		this._freshAuth = { ...options, ...(options.methods ? { methods: [...options.methods] } : {}) };
		return this;
	}

	/** The action's fresh-auth requirement, if any. */
	getFreshAuth(): FreshAuthOptions | undefined {
		return this._freshAuth;
	}

	/** True when the action has a `visible` or `disabled` condition. */
	hasConditions(): boolean {
		return this._visible !== undefined || this._disabled !== undefined;
	}

	/**
	 * The action's state for a record and a user. A condition that throws counts as
	 * hidden (fail closed).
	 */
	async stateFor(context: ActionConditionContext): Promise<ActionState> {
		const check = async (condition: ActionCondition | undefined, fallback: boolean): Promise<boolean> => {
			if (condition === undefined) return fallback;
			if (typeof condition !== 'function') return condition;
			return !!(await condition(context));
		};
		try {
			return {
				visible: await check(this._visible, true),
				disabled: await check(this._disabled, false),
			};
		} catch {
			return { visible: false, disabled: true };
		}
	}

	/**
	 * Mark this action as a file export/download in the given format (e.g. 'csv').
	 * The frontend triggers a download from the resource's export endpoint instead
	 * of the standard action request/toast flow.
	 */
	exportsTo(format: string): this {
		this._export = format;
		return this;
	}

	getExport(): string | undefined {
		return this._export;
	}

	/**
	 * Set the action's handler inline. Core runs it on `POST /:slug/actions` when the
	 * resource's static `actions()` has no handler of this name (a static one wins). It
	 * receives `{ records, formData, user, request, em }`, like a static handler.
	 */
	action(callback: ActionCallback): this;
	/**
	 * Set an async action handler that returns a result
	 */
	action(handler: ActionHandler): this;
	action(callbackOrHandler: ActionCallback | ActionHandler): this {
		// Check if it's a handler (returns Promise with success/message)
		if (callbackOrHandler.constructor.name === 'AsyncFunction' || callbackOrHandler.length === 1) {
			this._handler = callbackOrHandler as ActionHandler;
		} else {
			this._actionCallback = callbackOrHandler as ActionCallback;
		}
		return this;
	}

	getName(): string {
		return this._name;
	}

	getLabel(): string | undefined {
		return this._label;
	}

	getIcon(): string | undefined {
		return this._icon;
	}

	getColor(): string | undefined {
		return this._color;
	}

	getRequiresConfirmation(): boolean {
		return this._requiresConfirmation;
	}

	getModalHeading(): string | undefined {
		return this._modalHeading;
	}

	getModalDescription(): string | undefined {
		return this._modalDescription;
	}

	getActionCallback(): ActionCallback | undefined {
		return this._actionCallback;
	}

	getHandler(): ActionHandler | undefined {
		return this._handler;
	}

	hasHandler(): boolean {
		return this._handler !== undefined;
	}

	getForm(): SerializedForm | undefined {
		return this._formBuilder?.toJSON();
	}

	/** The action's form builder (to resolve per-request select options). */
	getFormBuilder(): FormBuilder | undefined {
		return this._formBuilder;
	}

	toJSON(): SerializedAction {
		return {
			type: 'action',
			name: this._name,
			label: this._label,
			icon: this._icon,
			color: this._color,
			requiresConfirmation: this.getRequiresConfirmation(),
			modalHeading: this._modalHeading,
			modalDescription: this._modalDescription,
			form: this.getForm(),
			...(this._submitLabel ? { submitLabel: this._submitLabel } : {}),
			...(this._export ? { export: this._export } : {}),
			...(this._writes ? { writes: true } : {}),
			...(this._freshAuth
				? {
						freshAuth: {
							...(this._freshAuth.within !== undefined
								? { within: parseDuration(this._freshAuth.within) }
								: {}),
							...(this._freshAuth.methods ? { methods: this._freshAuth.methods } : {}),
						},
					}
				: {}),
		};
	}

	private static _configurator = makeConfigurable<Action>();

	/**
	 * Register a callback that mutates every action (and bulk action) in the panel.
	 * Applied during global configuration, before serialization.
	 * @example
	 * Action.configureUsing((action) => {
	 *   if (action.getColor() === 'danger') action.requiresConfirmation();
	 * });
	 */
	static configureUsing(cb: (action: Action) => void): typeof Action {
		this._configurator.register(cb);
		return this;
	}

	/** Apply all registered global configuration callbacks to an action. */
	static applyConfiguration(action: Action): void {
		Action._configurator.apply(action);
	}

	/** Remove all registered global configuration callbacks. */
	static clearConfigurations(): void {
		Action._configurator.clear();
	}
}
