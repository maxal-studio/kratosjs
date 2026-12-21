import { Block, SerializedBlock } from './Block';
import { SerializedTable, TableBuilder } from '../tablebuilder';

export interface SerializedTableBlock extends SerializedBlock {
	type: 'table';
	/** The table to show (absent for `forResource`: the client loads the resource's table) */
	table?: SerializedTable;
	dataUrl?: string;
	/** A resource's own table: its schema, list and actions come from the resource's endpoints */
	resource?: string;
	/** Only these records of the resource (`recordIds`) */
	recordIds?: Array<string | number>;
	/** The key the record ids filter on (`id` by default, `_id` on MongoDB) */
	recordKey?: string;
}

/**
 * Block that displays a table: either a table with its own data URL (`make(table)`), or a
 * resource's own table (`forResource(slug)`), whose rows come from the resource's list and
 * whose row actions run on the resource's action endpoint with its access checks, as on the
 * resource page. `recordIds()` limits a resource table to some records (e.g. the result of
 * a form block's submit).
 */
export class TableBlock extends Block {
	protected blockType = 'table' as const;
	private _table?: SerializedTable;
	private _dataUrl?: string;
	private _resource?: string;
	private _recordIds?: Array<string | number>;
	private _recordKey?: string;

	constructor(table?: SerializedTable) {
		super();
		this._table = table;
	}

	/**
	 * Set the data URL (if different from default resource endpoint)
	 */
	dataUrl(url: string): this {
		this._dataUrl = url;
		return this;
	}

	/** Show only these records of the resource (`forResource`). */
	recordIds(ids: Array<string | number>, key: 'id' | '_id' = 'id'): this {
		this._recordIds = [...ids];
		this._recordKey = key;
		return this;
	}

	/**
	 * Create a TableBlock
	 */
	static make(table: TableBuilder): TableBlock {
		return new TableBlock(table.toJSON());
	}

	/** A resource's own table (schema, rows and actions from the resource's endpoints). */
	static forResource(slug: string): TableBlock {
		const block = new TableBlock();
		block._resource = slug;
		return block;
	}

	/**
	 * Serialize block to JSON
	 */
	toJSON(): SerializedTableBlock {
		return {
			type: 'table',
			...(this._table !== undefined && { table: this._table }),
			dataUrl: this._dataUrl,
			...(this._resource !== undefined && { resource: this._resource }),
			...(this._recordIds !== undefined && { recordIds: this._recordIds, recordKey: this._recordKey }),
			...(this._title !== undefined && { title: this._title }),
			...(this._subtitle !== undefined && { subtitle: this._subtitle }),
			...(this._columns !== undefined && { columns: this._columns }),
		};
	}
}
