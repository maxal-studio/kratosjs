/** The value of a dotted name (`author.name`) in the relations a row was loaded with. */
export const readPath = (row: any, name: string): unknown => name.split('.').reduce((at, part) => at?.[part], row);

/** A row without the value of a dotted name in its loaded relations. */
export function withoutPath(row: any, [name, ...rest]: string[]): any {
	if (Array.isArray(row)) return row.map(item => withoutPath(item, [name, ...rest]));
	if (row === null || typeof row !== 'object' || row[name] === undefined) return row;
	const { [name]: value, ...others } = row;
	return rest.length === 0 ? others : { ...others, [name]: withoutPath(value, rest) };
}
