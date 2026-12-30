import { Block, SerializedBlock } from './Block';

export type TextBlockTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export interface SerializedTextBlock extends SerializedBlock {
	type: 'text';
	text?: string;
	tone: TextBlockTone;
	icon?: string;
	link?: { label: string; url: string };
}

/**
 * A page block of plain text: a note, a warning, a thing to do, with a link where it leads.
 * @example
 * TextBlock.make('Three reviews wait for an answer.')
 *   .title('Reviews')
 *   .tone('warning')
 *   .link('Open the reviews', '/reviews')
 */
export class TextBlock extends Block {
	protected blockType = 'text' as const;
	private _tone: TextBlockTone = 'neutral';
	private _icon?: string;
	private _link?: { label: string; url: string };

	constructor(private _text?: string) {
		super();
	}

	/** @param text - Plain text; line breaks are kept */
	static make(text?: string): TextBlock {
		return new TextBlock(text);
	}

	/** Colour and default icon of the block. */
	tone(tone: TextBlockTone): this {
		this._tone = tone;
		return this;
	}

	/** A Lucide icon instead of the tone's own. */
	icon(icon: string): this {
		this._icon = icon;
		return this;
	}

	/**
	 * A link under the text.
	 * @param url - A path of the panel (`/reviews`, `/page/reports`) or an `http(s)://` address
	 */
	link(label: string, url: string): this {
		if (!/^(\/(?![/\\])|https?:\/\/)/i.test(url)) {
			throw new Error(
				`[kratosjs] TextBlock.link(): "${url}" is neither a path of the panel nor an http(s) address`,
			);
		}
		this._link = { label, url };
		return this;
	}

	toJSON(): SerializedTextBlock {
		return {
			type: 'text',
			tone: this._tone,
			...(this._text !== undefined && { text: this._text }),
			...(this._icon !== undefined && { icon: this._icon }),
			...(this._link && { link: this._link }),
			...(this._title !== undefined && { title: this._title }),
			...(this._subtitle !== undefined && { subtitle: this._subtitle }),
			...(this._columns !== undefined && { columns: this._columns }),
		};
	}
}
