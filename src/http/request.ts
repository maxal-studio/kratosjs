import type { KratosRequest, KratosRequestInit } from './types';
import { parseCookieHeader } from './cookies';
import { normalizeAddress, resolveClientIp, type TrustProxyFn } from './clientIp';
import { randomUUID } from 'node:crypto';
import { childLogger, getLogger, type KratosLogger } from './logger';

/** Ids accepted from a trusted `X-Request-Id`: short, and safe to log and echo. */
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;

function requestIdOf(
	panel:
		| {
				getRequestIdHeader?(): string | undefined;
				requestIdFromTrustedProxyOnly?(): boolean;
				getTrustProxyFn?(): TrustProxyFn | undefined;
		  }
		| undefined,
	headers: Record<string, string | string[] | undefined>,
	remoteAddress: string | undefined,
): string {
	const header = panel?.getRequestIdHeader?.();
	// The default header (trustProxy set) counts only when a trusted proxy connected
	const fromProxy = panel?.requestIdFromTrustedProxyOnly?.() ?? false;
	const trust = fromProxy ? panel?.getTrustProxyFn?.() : undefined;
	const trusted = !fromProxy || (!!trust && !!remoteAddress && trust(normalizeAddress(remoteAddress), 0));
	if (header && trusted) {
		const value = headers[header];
		const id = Array.isArray(value) ? value[0] : value;
		if (id && REQUEST_ID.test(id)) return id;
	}
	return randomUUID();
}

/**
 * Build the framework-neutral {@link KratosRequest} from an adapter-supplied init object.
 *
 * Core derives everything it can (path, cookies, case-insensitive header lookup,
 * media helpers bound to the panel) so adapters only map their native request's
 * primitive fields. Pipeline-populated fields (`authUser`, `panelResource`) start unset.
 */
export function buildKratosRequest(init: KratosRequestInit): KratosRequest {
	const headers: Record<string, string | string[] | undefined> = {};
	for (const [name, value] of Object.entries(init.headers)) {
		headers[name.toLowerCase()] = value;
	}

	const queryIndex = init.url.indexOf('?');
	const path = queryIndex === -1 ? init.url : init.url.slice(0, queryIndex);
	const panel = init.panel;

	const cookieHeader = headers['cookie'];

	let log: KratosLogger | undefined;
	const request: KratosRequest = {
		method: init.method.toUpperCase(),
		path,
		url: init.url,
		...forwardedOrigin(init, headers),
		ip: clientIp(init, headers),
		params: init.params ?? {},
		query: init.query ?? {},
		body: stripPrototypeKeys(init.body),
		headers,
		cookies: parseCookieHeader(Array.isArray(cookieHeader) ? cookieHeader[0] : cookieHeader),
		header(name: string): string | undefined {
			const value = headers[name.toLowerCase()];
			if (Array.isArray(value)) {
				return value[0];
			}
			return value;
		},
		raw: init.raw,
		id: requestIdOf(panel, headers, init.remoteAddress ?? init.ip),
		// Built on first use: most requests never log
		get log(): KratosLogger {
			log ??= childLogger(panel?.getLogger?.() ?? getLogger(), { requestId: request.id });
			return log;
		},
		panel,
		authUser: undefined,
		panelResource: undefined,
		// Request data: new keys need the receipt of the signed-in user's upload
		transformMediaFieldsForStorage: (data, formSchema, existing) =>
			panel.transformMediaFieldsForStorage(data, formSchema, { user: request.authUser, existing }),
		formatMediaKey: (key, bucketName) => panel.formatMediaKey(key, bucketName),
		resolveMediaUrl: mediaValue => panel.resolveMediaUrl(mediaValue),
		// On behalf of the signed-in user: the upload access-check hook runs by default
		uploadMedia: (file, options = {}) =>
			panel.uploadMedia(file, {
				user: request.authUser,
				resourceSlug: request.panelResource?.resourceClass.getSlug(),
				checkAccess: true,
				...options,
			}),
	};
	allowListAddresses.set(request, allowListAddress(init, headers));
	return request;
}

/** A host name or address with an optional port: letters, digits, `.`, `-`, `:` and IPv6 brackets. */
const VALID_HOST = /^[a-z0-9.\-:[\]]+$/i;

/**
 * `req.protocol` and `req.host`: the connection's own, or `X-Forwarded-Proto` /
 * `X-Forwarded-Host` when the connecting address is a trusted proxy
 * (`panel.http({ trustProxy })`). Without a trusted proxy a client could claim any
 * protocol or host, and links, redirects and cookies built from them would follow.
 */
function forwardedOrigin(
	init: KratosRequestInit,
	headers: Record<string, string | string[] | undefined>,
): { protocol: string; host: string | undefined } {
	// The request's own Host is held to the same pattern as X-Forwarded-Host: a value with
	// URL delimiters (`\` `/` `?` `#` `@`, spaces) could make an absolute URL built from it (the
	// OAuth callback without `redirectUri`, relation URLs) point at another site.
	const rawHost = init.host ?? (typeof headers['host'] === 'string' ? (headers['host'] as string) : undefined);
	const own = {
		protocol: init.protocol,
		host: rawHost && VALID_HOST.test(rawHost) ? rawHost : undefined,
	};
	const trust = (init.panel as { getTrustProxyFn?: () => TrustProxyFn | undefined }).getTrustProxyFn?.();
	const socket = init.remoteAddress ?? init.ip;
	if (!trust || !socket || !trust(normalizeAddress(socket), 0)) return own;

	const first = (value: string | string[] | undefined) => {
		const text = Array.isArray(value) ? value[0] : value;
		const part = text?.split(',')[0]?.trim();
		return part ? part : undefined;
	};
	const proto = first(headers['x-forwarded-proto'])?.toLowerCase();
	const host = first(headers['x-forwarded-host']);
	return {
		protocol: proto === 'https' || proto === 'http' ? proto : own.protocol,
		host: host && VALID_HOST.test(host) ? host : own.host,
	};
}

/**
 * Remove `__proto__` keys, and `prototype` under `constructor`, from a parsed JSON body
 * (in place). `JSON.parse` keeps them as own keys; a later `Object.assign` or deep merge
 * of the body would then change `Object.prototype` (prototype pollution). Same on
 * every adapter.
 */
export function stripPrototypeKeys<T>(value: T, depth = 0): T {
	if (value === null || typeof value !== 'object' || depth > 64) return value;
	if (Array.isArray(value)) {
		for (const item of value) stripPrototypeKeys(item, depth + 1);
		return value;
	}
	if (Buffer.isBuffer(value)) return value;
	const record = value as Record<string, unknown>;
	if (Object.prototype.hasOwnProperty.call(record, '__proto__')) delete record['__proto__'];
	const ctor = Object.prototype.hasOwnProperty.call(record, 'constructor') ? record.constructor : undefined;
	if (ctor && typeof ctor === 'object' && Object.prototype.hasOwnProperty.call(ctor, 'prototype')) {
		delete (ctor as Record<string, unknown>).prototype;
	}
	for (const key of Object.keys(record)) stripPrototypeKeys(record[key], depth + 1);
	return value;
}

/** The address `panel.http({ allowIps })` checks, per request (see {@link clientAddressForAllowList}). */
const allowListAddresses = new WeakMap<KratosRequest, string | undefined>();

const TRUST_NOBODY: TrustProxyFn = () => false;

/** The connecting socket, through `X-Forwarded-For` only with the panel's own `trustProxy`. */
function allowListAddress(
	init: KratosRequestInit,
	headers: Record<string, string | string[] | undefined>,
): string | undefined {
	const trust = (init.panel as { getTrustProxyFn?: () => TrustProxyFn | undefined }).getTrustProxyFn?.();
	return resolveClientIp(init.remoteAddress ?? init.ip, headers['x-forwarded-for'], trust ?? TRUST_NOBODY);
}

/**
 * The client address `panel.http({ allowIps })` checks for a request: the one adapters
 * check (`AdapterInitContext.clientAllowed`), resolved from the connecting socket with the
 * panel's `trustProxy` only. `req.ip` may instead be the framework's own pick when
 * `trustProxy` is unset (a shared Express app with `trust proxy` on). @internal
 */
export function clientAddressForAllowList(req: KratosRequest): string | undefined {
	return allowListAddresses.has(req) ? allowListAddresses.get(req) : req.ip;
}

/** `req.ip`: resolved through trusted proxies when `panel.http({ trustProxy })` is set. */
function clientIp(init: KratosRequestInit, headers: Record<string, string | string[] | undefined>): string | undefined {
	const trust = (init.panel as { getTrustProxyFn?: () => TrustProxyFn | undefined }).getTrustProxyFn?.();
	if (!trust) return init.ip ?? init.remoteAddress;
	return resolveClientIp(init.remoteAddress ?? init.ip, headers['x-forwarded-for'], trust);
}

/**
 * Parse a human-readable byte size ('50mb', '1gb', '512kb', or a plain number of bytes).
 * Used by adapters to honor {@link import('./types').AdapterInitContext.bodyLimit}.
 */
export function parseByteSize(size: string): number {
	const match = /^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?$/i.exec(size.trim());
	if (!match) {
		throw new Error(`[kratosjs] Invalid byte size: "${size}"`);
	}
	const value = parseFloat(match[1]);
	const unit = (match[2] || 'b').toLowerCase();
	const factor = { b: 1, kb: 1024, mb: 1024 * 1024, gb: 1024 * 1024 * 1024 }[unit]!;
	return Math.floor(value * factor);
}
