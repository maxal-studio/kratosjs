import net from 'node:net';

/**
 * Which proxies in front of the app may set `X-Forwarded-For`
 * (`panel.http({ trustProxy })`, same meaning as Express's `trust proxy`):
 * - `false` (default): ignore the header; `req.ip` is the connecting address;
 * - `true`: trust every hop; `req.ip` is the left-most (original client) address;
 * - a number `n`: trust the `n` closest hops (e.g. `1` behind one load balancer);
 * - addresses / CIDRs / keywords, as an array or a comma-separated string:
 *   `'10.0.0.0/8'`, `['loopback', '172.16.0.0/12']`. Keywords: `loopback`,
 *   `linklocal`, `uniquelocal`.
 */
export type TrustProxy = boolean | number | string | string[];

/** Decides whether the address at `hop` (0 = the connecting socket) is a trusted proxy. */
export type TrustProxyFn = (address: string, hop: number) => boolean;

const KEYWORDS: Record<string, string[]> = {
	loopback: ['127.0.0.1/8', '::1/128'],
	linklocal: ['169.254.0.0/16', 'fe80::/10'],
	uniquelocal: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7'],
};

const TRUST_NONE: TrustProxyFn = () => false;

/** Compile a {@link TrustProxy} setting once; throws on an invalid address or CIDR. */
export function compileTrustProxy(value: TrustProxy | undefined): TrustProxyFn {
	if (value === undefined || value === false) return TRUST_NONE;
	if (value === true) return () => true;
	if (typeof value === 'number') {
		if (!Number.isInteger(value) || value < 0) {
			throw new Error(`[kratosjs] trustProxy: a hop count must be a whole number >= 0, got ${value}`);
		}
		return (_address, hop) => hop < value;
	}

	const check = compileAddressList(value, 'trustProxy');
	return address => check(address);
}

/**
 * True when a {@link TrustProxy} setting trusts any address as a proxy: `true`, or a list
 * with a `/0` range (`0.0.0.0/0`, `::/0`). Then the client can pick its own address with
 * `X-Forwarded-For`, so `allowIps` refuses it.
 */
export function trustsEveryAddress(value: TrustProxy | undefined): boolean {
	if (value === true) return true;
	if (typeof value !== 'string' && !Array.isArray(value)) return false;
	const entries = Array.isArray(value) ? value : value.split(',');
	return entries.some(entry => /\/0+$/.test(entry.trim()));
}

/**
 * Compile addresses / CIDRs / keywords (`loopback`, `linklocal`, `uniquelocal`), as an
 * array or a comma-separated string, into a membership test; throws on an invalid entry
 * (the message names `option`).
 */
export function compileAddressList(value: string | string[], option: string): (address: string) => boolean {
	const entries = (Array.isArray(value) ? value : value.split(','))
		.map(entry => entry.trim())
		.filter(Boolean)
		.flatMap(entry => KEYWORDS[entry.toLowerCase()] ?? [entry]);
	const list = new net.BlockList();
	for (const entry of entries) {
		const [address, prefix] = entry.split('/');
		const family = net.isIP(address);
		if (!family) throw new Error(`[kratosjs] ${option}: "${entry}" is not an IP address or CIDR`);
		const type = family === 4 ? 'ipv4' : 'ipv6';
		if (prefix === undefined) {
			list.addAddress(address, type);
		} else {
			const bits = Number(prefix);
			if (!Number.isInteger(bits) || bits < 0 || bits > (family === 4 ? 32 : 128)) {
				throw new Error(`[kratosjs] ${option}: "${entry}" has an invalid prefix length`);
			}
			list.addSubnet(address, bits, type);
		}
	}
	return address => {
		const normalized = normalizeAddress(address);
		const family = net.isIP(normalized);
		return family !== 0 && list.check(normalized, family === 4 ? 'ipv4' : 'ipv6');
	};
}

/**
 * The `panel.http({ allowIps })` check adapters call for every request
 * (`AdapterInitContext.clientAllowed`): the client address, resolved from the connecting
 * socket and `X-Forwarded-For` with `trust`, must be in `allowIps`. A request whose
 * address can't be resolved is refused.
 */
export function compileClientFilter(
	allowIps: string | string[],
	trust: TrustProxyFn | undefined,
): (remoteAddress: string | undefined, headers: Record<string, string | string[] | undefined>) => boolean {
	const allowed = compileAddressList(allowIps, 'allowIps');
	const trustFn = trust ?? TRUST_NONE;
	return (remoteAddress, headers) => {
		const ip = resolveClientIp(remoteAddress, headers['x-forwarded-for'], trustFn);
		return ip !== undefined && allowed(ip);
	};
}

/**
 * The client address of a request: walk from the connecting socket through
 * `X-Forwarded-For` (right to left) while each hop is a trusted proxy, and return the
 * first untrusted address (or the left-most one when every hop is trusted).
 */
export function resolveClientIp(
	remoteAddress: string | undefined,
	forwardedFor: string | string[] | undefined,
	trust: TrustProxyFn,
): string | undefined {
	const socket = remoteAddress ? normalizeAddress(remoteAddress) : undefined;
	if (!socket || trust === TRUST_NONE) return socket;

	const header = Array.isArray(forwardedFor) ? forwardedFor.join(',') : (forwardedFor ?? '');
	const forwarded = header
		.split(',')
		.map(part => part.trim())
		.filter(Boolean)
		.reverse();
	const chain = [socket, ...forwarded.map(normalizeAddress)];
	for (let hop = 0; hop < chain.length - 1; hop++) {
		if (!trust(chain[hop], hop)) return chain[hop];
		// A forwarded value that is not an IP address (sent by a client, passed on by the
		// proxy) ends the walk: the last real address is the answer.
		if (net.isIP(chain[hop + 1]) === 0) return chain[hop];
	}
	return chain[chain.length - 1];
}

/** `::ffff:1.2.3.4` → `1.2.3.4`; strips an IPv6 zone and the port of `1.2.3.4:5678`. */
export function normalizeAddress(address: string): string {
	let value = address.trim();
	if (value.startsWith('[')) value = value.slice(1, value.indexOf(']')); // [::1]:443
	const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(value);
	if (mapped) return mapped[1];
	if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(value)) return value.slice(0, value.lastIndexOf(':'));
	const zone = value.indexOf('%');
	return zone === -1 ? value : value.slice(0, zone);
}
