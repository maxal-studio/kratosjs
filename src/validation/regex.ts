/** Flags kept when a RegExp is serialized into a `regex:` rule (g/y make test() stateful). */
const KEPT_FLAGS = /[imsu]/g;

/**
 * Serialize a `.regex()` pattern into a rule parameter. A string or a RegExp without
 * (kept) flags gives the bare source, exactly as before; a RegExp with flags gives
 * `/source/flags`, which {@link parseRegexParam} reads back.
 */
export function serializeRegexPattern(pattern: string | RegExp): string {
	if (!(pattern instanceof RegExp)) return String(pattern);
	const flags = (pattern.flags.match(KEPT_FLAGS) ?? []).join('');
	return flags ? `/${pattern.source}/${flags}` : pattern.source;
}

/** Build the RegExp of a `regex:` rule parameter (`/source/flags` only when it has flags). */
export function parseRegexParam(param: string): RegExp {
	const flagged = /^\/([\s\S]*)\/([imsu]+)$/.exec(param);
	return flagged ? new RegExp(flagged[1], flagged[2]) : new RegExp(param);
}
