/**
 * Node HTTP server settings every adapter applies when it owns the server
 * (`panel.http({ host, requestTimeout, headersTimeout, keepAliveTimeout })`).
 */
export interface ServerOptions {
	/** Interface to listen on, e.g. `'127.0.0.1'` or `'::'`. Default: all interfaces. */
	host?: string;
	/** Most time to receive a whole request, in ms (Node default 300000). `0` = none. */
	requestTimeout?: number;
	/** Most time to receive the request headers, in ms (Node default 60000). */
	headersTimeout?: number;
	/**
	 * How long an idle keep-alive connection stays open, in ms (Node default 5000). Behind
	 * a load balancer, set it above the balancer's idle timeout (e.g. 65000 for 60 s).
	 */
	keepAliveTimeout?: number;
}

/** Apply the timeouts of {@link ServerOptions} to a Node `http.Server`. */
export function applyServerTimeouts(
	server: { requestTimeout?: number; headersTimeout?: number; keepAliveTimeout?: number } | undefined,
	options: ServerOptions | undefined,
): void {
	if (!server || !options) return;
	if (options.requestTimeout !== undefined) server.requestTimeout = options.requestTimeout;
	if (options.headersTimeout !== undefined) server.headersTimeout = options.headersTimeout;
	if (options.keepAliveTimeout !== undefined) server.keepAliveTimeout = options.keepAliveTimeout;
}
