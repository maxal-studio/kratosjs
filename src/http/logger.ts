/**
 * The framework's logger. Core writes its warnings and unexpected errors here, every
 * request gets a child (`req.log`) that adds the request id, and the access log
 * (`panel.http({ accessLog: true })`) writes one line per request.
 *
 * Plug in pino, winston or your platform's logger with `panel.logger(logger)`. The
 * signature is `(message, fields?)`; wrap pino as
 * `{ info: (msg, fields) => pino.info(fields ?? {}, msg), ... }`.
 */
export interface KratosLogger {
	debug(message: string, fields?: Record<string, unknown>): void;
	info(message: string, fields?: Record<string, unknown>): void;
	warn(message: string, fields?: Record<string, unknown>): void;
	error(message: string, fields?: Record<string, unknown>): void;
	/** Optional: a logger that adds `bindings` to every line (used for `req.log`). */
	child?(bindings: Record<string, unknown>): KratosLogger;
}

function write(method: 'debug' | 'info' | 'warn' | 'error', message: string, fields?: Record<string, unknown>): void {
	const line = `[kratosjs] ${message}`;
	if (fields && Object.keys(fields).length > 0) console[method](line, fields);
	else console[method](line);
}

/** The default logger: `console`, `[kratosjs]`-prefixed; debug lines only with `KRATOS_DEBUG=1`. */
export const consoleLogger: KratosLogger = {
	debug: (message, fields) => {
		if (process.env.KRATOS_DEBUG) write('debug', message, fields);
	},
	info: (message, fields) => write('info', message, fields),
	warn: (message, fields) => write('warn', message, fields),
	error: (message, fields) => write('error', message, fields),
};

/** A logger that writes nothing (`panel.logger(false)`). */
export const silentLogger: KratosLogger = {
	debug: () => {},
	info: () => {},
	warn: () => {},
	error: () => {},
};

let activeLogger: KratosLogger = consoleLogger;

/** The logger core writes to (the one passed to `panel.logger()`, else the console). */
export function getLogger(): KratosLogger {
	return activeLogger;
}

/** Set the logger core writes to. `panel.logger()` calls this. @internal */
export function setLogger(logger: KratosLogger): void {
	activeLogger = logger;
}

/** A logger that adds `bindings` to every line: the logger's own `child()`, or a wrapper. */
export function childLogger(logger: KratosLogger, bindings: Record<string, unknown>): KratosLogger {
	if (typeof logger.child === 'function') return logger.child(bindings);
	const merge = (fields?: Record<string, unknown>) => ({ ...bindings, ...fields });
	return {
		debug: (message, fields) => logger.debug(message, merge(fields)),
		info: (message, fields) => logger.info(message, merge(fields)),
		warn: (message, fields) => logger.warn(message, merge(fields)),
		error: (message, fields) => logger.error(message, merge(fields)),
		child: more => childLogger(logger, { ...bindings, ...more }),
	};
}
