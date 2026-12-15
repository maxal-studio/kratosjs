/**
 * The Standard Schema interface (https://standardschema.dev), implemented by zod, valibot,
 * arktype and others. Route schemas accept any of them; core never imports a library.
 * Copied from the spec (MIT), as the spec asks.
 */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
	readonly '~standard': StandardSchemaV1.Props<Input, Output>;
}

// eslint-disable-next-line @typescript-eslint/no-namespace
export declare namespace StandardSchemaV1 {
	export interface Props<Input = unknown, Output = Input> {
		readonly version: 1;
		readonly vendor: string;
		readonly validate: (value: unknown) => Result<Output> | Promise<Result<Output>>;
		readonly types?: Types<Input, Output> | undefined;
		/** Standard JSON Schema (zod >= 4.2): converts the schema for OpenAPI. */
		readonly jsonSchema?: JsonSchemaConverter | undefined;
	}
	export type Result<Output> = SuccessResult<Output> | FailureResult;
	export interface SuccessResult<Output> {
		readonly value: Output;
		readonly issues?: undefined;
	}
	export interface FailureResult {
		readonly issues: ReadonlyArray<Issue>;
	}
	export interface Issue {
		readonly message: string;
		readonly path?: ReadonlyArray<PropertyKey | PathSegment> | undefined;
	}
	export interface PathSegment {
		readonly key: PropertyKey;
	}
	export interface Types<Input = unknown, Output = Input> {
		readonly input: Input;
		readonly output: Output;
	}
	export interface JsonSchemaConverter {
		readonly input: (options: { target: string }) => Record<string, unknown>;
		readonly output: (options: { target: string }) => Record<string, unknown>;
	}
	export type InferInput<Schema extends StandardSchemaV1> = NonNullable<Schema['~standard']['types']>['input'];
	export type InferOutput<Schema extends StandardSchemaV1> = NonNullable<Schema['~standard']['types']>['output'];
}

/** True when `value` implements Standard Schema. */
export function isStandardSchema(value: unknown): value is StandardSchemaV1 {
	const props = (value as { '~standard'?: { validate?: unknown } } | null)?.['~standard'];
	return typeof props === 'object' && props !== null && typeof props.validate === 'function';
}

/** `a.b.0.c` for an issue path. */
export function issuePath(issue: StandardSchemaV1.Issue): string {
	return (issue.path ?? [])
		.map(segment => (typeof segment === 'object' && segment !== null ? segment.key : segment))
		.map(String)
		.join('.');
}
