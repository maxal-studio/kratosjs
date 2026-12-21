import { SqliteDriver } from '@mikro-orm/sqlite';
import { Panel, type ResourceClass } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';

/** A panel over an in-memory SQLite database, served by the in-memory HTTP adapter. */
export interface SqlitePanel {
	panel: Panel;
	api: string;
	post: (path: string, body?: unknown) => Promise<Response>;
	get: (path: string) => Promise<Response>;
	close: () => Promise<void>;
}

/**
 * Start a panel without auth over SQLite for HTTP tests. `configure` runs before
 * `start()` (register hooks there).
 */
export async function startSqlitePanel(
	entities: any[],
	resources: ResourceClass[] | any[],
	configure?: (panel: Panel) => void,
): Promise<SqlitePanel> {
	const adapter = new InMemoryHttpAdapter();
	const panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities, allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.resources(resources as any);
	configure?.(panel);
	await panel.start(0);
	const api = `http://127.0.0.1:${adapter.getPort()}/kratosjs/api`;
	const send = (method: string, path: string, body?: unknown) =>
		fetch(`${api}${path}`, {
			method,
			headers: { 'Content-Type': 'application/json' },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	return {
		panel,
		api,
		post: (path, body = {}) => send('POST', path, body),
		get: path => send('GET', path),
		close: () => adapter.close(),
	};
}
