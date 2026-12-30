import { Block, SerializedBlock } from './Block';
import { FormBuilder, SerializedForm } from '../formbuilder';
import { configureFormOnce } from '../panel/applyGlobalConfiguration';
import type { EntityManager } from '@mikro-orm/core';
import type { AuthUser } from '../auth/types';
import type { KratosRequest } from '../http/types';

/**
 * Serialized form block
 */
export interface SerializedFormBlock extends SerializedBlock {
	type: 'form';
	form: SerializedForm;
	/** The block's name on its page (`FormBlock.name()`), the `:block` of its submit route */
	name?: string;
	/** True when the block has an `onSubmit` handler (the page answer sets `submitUrl`) */
	handlesSubmit?: boolean;
	submitUrl?: string;
	dataUrl?: string;
	initialData?: Record<string, any>;
}

/** What a form block's `onSubmit` handler receives. */
export interface FormBlockSubmitContext {
	/** The submitted values, validated with the block's form (only its fields) */
	data: Record<string, any>;
	/** The signed-in user */
	user?: AuthUser;
	/** The request's entity manager (undefined without an ORM) */
	em?: EntityManager;
	/** The framework-neutral request */
	request: KratosRequest;
}

/** What a form block's `onSubmit` handler returns (nothing is a plain success). */
export interface FormBlockSubmitResult {
	/** Shown to the user after the submit */
	message?: string;
	/** Navigate there (`/path` in the admin client, or an `http(s)://` URL) */
	redirect?: string;
	/** Blocks rendered under the form (a result table, widgets, …) */
	blocks?: Block[];
}

export type FormBlockSubmitHandler = (
	context: FormBlockSubmitContext,
) => Promise<FormBlockSubmitResult | void> | FormBlockSubmitResult | void;

/**
 * Block that displays a form.
 *
 * With `onSubmit`, the panel serves `POST <api>/pages/:page/blocks/:name/submit` for it:
 * auth like every panel route, the page's access check, the block must still be on the
 * page after `pageBlocksFilter`, and the data is validated with the block's form before
 * the handler runs. The blocks the handler returns are rendered under the form.
 *
 * @example
 * FormBlock.make(FormBuilder.make().schema([TextInput.make('email').required()]))
 *   .name('lookup')
 *   .onSubmit(async ({ data, em }) => {
 *     const account = await em!.findOne(Account, { email: data.email });
 *     if (!account) return { message: 'No account' };
 *     return { blocks: [TableBlock.forResource('accounts').recordIds([account.id])] };
 *   });
 */
export class FormBlock extends Block {
	protected blockType = 'form' as const;
	private _form: SerializedForm;
	private _formBuilder?: FormBuilder;
	private _name?: string;
	private _onSubmit?: FormBlockSubmitHandler;
	private _submitUrl?: string;
	private _dataUrl?: string;
	private _initialData?: Record<string, any>;

	constructor(form: SerializedForm, formBuilder?: FormBuilder) {
		super();
		this._form = form;
		this._formBuilder = formBuilder;
	}

	/**
	 * The block's name on its page: the `:block` of its submit route. Required with
	 * `onSubmit`; unique on the page.
	 */
	name(name: string): this {
		this._name = name;
		return this;
	}

	getName(): string | undefined {
		return this._name;
	}

	/** Handle the form's submit on the server (see the class docs). */
	onSubmit(handler: FormBlockSubmitHandler): this {
		this._onSubmit = handler;
		return this;
	}

	getSubmitHandler(): FormBlockSubmitHandler | undefined {
		return this._onSubmit;
	}

	/** The serialized form */
	getForm(): SerializedForm {
		if (!this._formBuilder) return this._form;
		configureFormOnce(this._formBuilder);
		return this._formBuilder.toJSON();
	}

	/** The form builder (to resolve per-request select options) */
	getFormBuilder(): FormBuilder | undefined {
		return this._formBuilder;
	}

	/**
	 * Set the URL the form posts to, relative to the panel API (your own route). Not needed
	 * with `onSubmit`.
	 */
	submitUrl(url: string): this {
		this._submitUrl = url;
		return this;
	}

	/**
	 * Alias for submitUrl
	 */
	saveUrl(url: string): this {
		return this.submitUrl(url);
	}

	/**
	 * Set the data URL to fetch initial form data
	 */
	dataUrl(url: string): this {
		this._dataUrl = url;
		return this;
	}

	/**
	 * Set initial form data
	 */
	initialData(data: Record<string, any>): this {
		this._initialData = data;
		return this;
	}

	/**
	 * Create a FormBlock from a FormBuilder
	 */
	static make(form: FormBuilder): FormBlock {
		return new FormBlock(form.toJSON(), form);
	}

	/**
	 * Serialize block to JSON
	 */
	toJSON(): SerializedFormBlock {
		if (this._onSubmit && !this._name) {
			throw new Error("[kratosjs] FormBlock.onSubmit() needs a name: FormBlock.make(form).name('lookup')");
		}
		return {
			type: 'form',
			form: this.getForm(),
			...(this._name !== undefined && { name: this._name }),
			...(this._onSubmit && { handlesSubmit: true }),
			submitUrl: this._submitUrl,
			dataUrl: this._dataUrl,
			initialData: this._initialData,
			...(this._title !== undefined && { title: this._title }),
			...(this._subtitle !== undefined && { subtitle: this._subtitle }),
			...(this._columns !== undefined && { columns: this._columns }),
		};
	}
}
