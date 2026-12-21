import type { RouteOptions } from '../views/types';
import type { StandardSchemaV1 } from './standardSchema';

type Json = Record<string, any>;

/** `panel.openapi()` settings. */
export interface OpenApiOptions {
	/** Where the document is served (default `/openapi.json`); `false` serves nothing. */
	path?: string | false;
	info: { title: string; version: string; description?: string };
	servers?: { url: string; description?: string }[];
	/** OpenAPI version of the document (default `'3.1'`; `'3.0'` for older generators). */
	version?: '3.0' | '3.1';
	/**
	 * Which routes appear. Default: those with a `schema` or `openapi` option (not `hidden`).
	 * The panel's own admin API is never listed.
	 */
	include?: (route: OpenApiRoute) => boolean;
	/**
	 * Convert a schema to JSON Schema, for libraries without Standard JSON Schema support
	 * (zod >= 4.2 has it). Default: `schema['~standard'].jsonSchema[io]()`.
	 */
	toJSONSchema?: (schema: StandardSchemaV1, io: 'input' | 'output') => Json;
	/** The error body schema (default: the default `{ message, code, … }`), for `panel.http({ formatError })`. */
	errorSchema?: Json;
	/** Security schemes besides the guards' (added when a route needs auth). */
	securitySchemes?: Record<string, Json>;
}

/** A route as `panel.openapi()` sees it. */
export interface OpenApiRoute {
	method: string;
	/** The full path, with the base path for `adminRoute()` routes. */
	path: string;
	options?: RouteOptions;
	/** `'required'`, `'optional'` or undefined (public). */
	auth?: 'required' | 'optional';
	/**
	 * The guards the route accepts (5.0): a session guard is documented as its cookie, a token
	 * guard as a bearer token. Without them (no `panel.auth()`), `bearerAuth`.
	 */
	guards?: Array<{ name: string; kind: 'session' | 'token'; cookie?: string }>;
}

const DEFAULT_ERROR_SCHEMA: Json = {
	type: 'object',
	required: ['message', 'code'],
	properties: {
		message: { type: 'string' },
		code: { type: 'string' },
		details: {},
		requestId: { type: 'string' },
		field: { type: 'string' },
		rule: { type: 'string' },
	},
};

const METHOD_ORDER = ['get', 'post', 'put', 'patch', 'delete'];

/** Build the OpenAPI document of `routes`. Same routes, same document (keys are sorted). */
export function buildOpenApiDocument(routes: OpenApiRoute[], options: OpenApiOptions): Json {
	const version = options.version ?? '3.1';
	const components = new Components(version, options.toJSONSchema);
	const include =
		options.include ??
		((route: OpenApiRoute) => route.options?.schema !== undefined || route.options?.openapi !== undefined);
	const selected = routes
		.filter(route => !route.options?.openapi?.hidden && include(route))
		.sort(
			(a, b) =>
				a.path.localeCompare(b.path) ||
				METHOD_ORDER.indexOf(a.method.toLowerCase()) - METHOD_ORDER.indexOf(b.method.toLowerCase()),
		);

	const paths: Json = {};
	const operationIds = new Set<string>();
	let usesBearer = false;
	const guardSchemes: Json = {};
	components.add('Error', options.errorSchema ?? DEFAULT_ERROR_SCHEMA);

	for (const route of selected) {
		const meta = route.options?.openapi ?? {};
		const schema = route.options?.schema;
		const operation: Json = {};
		if (meta.operationId) {
			if (operationIds.has(meta.operationId))
				throw new Error(`[kratosjs] openapi: duplicate operationId ${meta.operationId}`);
			operationIds.add(meta.operationId);
			operation.operationId = meta.operationId;
		}
		if (meta.summary) operation.summary = meta.summary;
		if (meta.description) operation.description = meta.description;
		if (meta.tags?.length) operation.tags = meta.tags;
		if (meta.deprecated) operation.deprecated = true;

		const name = meta.operationId ? meta.operationId[0].toUpperCase() + meta.operationId.slice(1) : undefined;

		// Parameters: every `:name` of the path, typed from schema.params when it has them
		const pathParams = components.properties(schema?.params);
		const parameters: Json[] = [];
		for (const [, param] of route.path.matchAll(/:(\w+)/g)) {
			parameters.push({
				name: param,
				in: 'path',
				required: true,
				schema: pathParams.properties[param] ?? { type: 'string' },
			});
		}
		const query = components.properties(schema?.query);
		for (const [param, property] of Object.entries(query.properties)) {
			parameters.push({ name: param, in: 'query', required: query.required.has(param), schema: property });
		}
		if (parameters.length) operation.parameters = parameters;

		if (schema?.body) {
			operation.requestBody = {
				required: true,
				content: {
					'application/json': { schema: components.body(schema.body, 'input', name && `${name}Request`) },
				},
			};
		}

		const auth = route.auth;
		// One security requirement per accepted guard (any one of them authenticates)
		const schemes: string[] = [];
		if (auth && !meta.security) {
			if (!route.guards?.length) {
				schemes.push('bearerAuth');
				usesBearer = true;
			}
			for (const guard of route.guards ?? []) {
				const scheme = `${guard.name}${guard.kind === 'session' ? 'Session' : 'Token'}`;
				schemes.push(scheme);
				guardSchemes[scheme] ??=
					guard.kind === 'session'
						? { type: 'apiKey', in: 'cookie', name: guard.cookie ?? `kratos_${guard.name}_session` }
						: { type: 'http', scheme: 'bearer', bearerFormat: 'kjs personal access token' };
			}
		}
		const requirements = schemes.map(scheme => ({ [scheme]: [] }));
		if (meta.security) operation.security = meta.security;
		else if (auth === 'required') operation.security = requirements;
		else if (auth === 'optional') operation.security = [{}, ...requirements];

		const responses: Json = {};
		const declared = Object.entries(schema?.response ?? {});
		for (const [status, response] of declared) {
			const suffix = declared.length > 1 ? status : '';
			responses[status] =
				response === null
					? { description: 'No content' }
					: {
							description: 'Success',
							content: {
								'application/json': {
									schema: components.body(response, 'output', name && `${name}Response${suffix}`),
								},
							},
						};
		}
		if (declared.length === 0) responses['200'] = { description: 'Success' };
		const errorStatuses = new Set<number>(meta.errors ?? []);
		if (schema?.params || schema?.query || schema?.body) errorStatuses.add(400);
		if (auth === 'required') errorStatuses.add(401);
		if (route.options?.rateLimit) errorStatuses.add(429);
		const errorBody = { content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };
		for (const status of [...errorStatuses].sort())
			responses[String(status)] = { description: 'Error', ...errorBody };
		responses.default = { description: 'Error', ...errorBody };
		operation.responses = responses;

		const path = route.path.replace(/:(\w+)/g, '{$1}');
		paths[path] ??= {};
		paths[path][route.method.toLowerCase()] = operation;
	}

	const securitySchemes: Json = { ...guardSchemes, ...(options.securitySchemes ?? {}) };
	if (usesBearer && !securitySchemes.bearerAuth) {
		securitySchemes.bearerAuth = { type: 'http', scheme: 'bearer' };
	}
	return {
		openapi: version === '3.0' ? '3.0.3' : '3.1.0',
		info: options.info,
		...(options.servers ? { servers: options.servers } : {}),
		paths,
		components: {
			schemas: sortKeys(components.schemas),
			...(Object.keys(securitySchemes).length ? { securitySchemes: sortKeys(securitySchemes) } : {}),
		},
	};
}

class Components {
	readonly schemas: Json = {};

	constructor(
		private readonly version: '3.0' | '3.1',
		private readonly convert?: (schema: StandardSchemaV1, io: 'input' | 'output') => Json,
	) {}

	/** A body schema: a `$ref` to a named component, or inline when the route has no operationId. */
	body(schema: StandardSchemaV1, io: 'input' | 'output', name?: string): Json {
		const json = this.json(schema, io);
		return name ? { $ref: `#/components/schemas/${this.add(name, json)}` } : json;
	}

	/** The properties (and required names) of an object schema, for parameters. */
	properties(schema: StandardSchemaV1 | undefined): { properties: Json; required: Set<string> } {
		if (!schema) return { properties: {}, required: new Set() };
		const json = this.json(schema, 'input');
		return {
			properties: (json.properties ?? {}) as Json,
			required: new Set<string>((json.required ?? []) as string[]),
		};
	}

	/** Add a component; a different schema under a taken name gets a numbered name. */
	add(name: string, schema: Json): string {
		let candidate = name;
		for (let n = 2; this.schemas[candidate] && stable(this.schemas[candidate]) !== stable(schema); n++) {
			candidate = `${name}${n}`;
		}
		this.schemas[candidate] = schema;
		return candidate;
	}

	private json(schema: StandardSchemaV1, io: 'input' | 'output'): Json {
		let json: Json;
		if (this.convert) json = this.convert(schema, io);
		else {
			const converter = schema['~standard'].jsonSchema;
			if (!converter) return {};
			json = converter[io]({ target: this.version === '3.0' ? 'openapi-3.0' : 'draft-2020-12' });
		}
		// Nested definitions become components; their refs point there
		const defs: Json = { ...(json.$defs ?? {}), ...(json.definitions ?? {}) };
		const renamed: Record<string, string> = {};
		for (const [defName, def] of Object.entries(defs)) renamed[defName] = this.add(defName, rewriteRefs(def, {}));
		const root = rewriteRefs(json, renamed);
		delete root.$defs;
		delete root.definitions;
		delete root.$schema;
		delete root.id;
		return root;
	}
}

function rewriteRefs(value: any, renamed: Record<string, string>): any {
	if (Array.isArray(value)) return value.map(item => rewriteRefs(item, renamed));
	if (!value || typeof value !== 'object') return value;
	const out: Json = {};
	for (const [key, child] of Object.entries(value)) {
		if (key === '$ref' && typeof child === 'string') {
			const match = /^#\/(?:\$defs|definitions)\/(.+)$/.exec(child);
			out[key] = match ? `#/components/schemas/${renamed[match[1]] ?? match[1]}` : child;
		} else {
			out[key] = rewriteRefs(child, renamed);
		}
	}
	return out;
}

function sortKeys<T extends Json>(value: T): T {
	return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) as T;
}

function stable(value: unknown): string {
	return JSON.stringify(value, (_key, child) =>
		child && typeof child === 'object' && !Array.isArray(child)
			? Object.fromEntries(Object.entries(child).sort(([a], [b]) => a.localeCompare(b)))
			: child,
	);
}
