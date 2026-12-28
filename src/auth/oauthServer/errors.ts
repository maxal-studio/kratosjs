/** The error codes of RFC 6749 this server answers with. */
export type OAuthErrorCode =
	| 'invalid_request'
	| 'invalid_client'
	| 'invalid_grant'
	| 'invalid_scope'
	| 'unsupported_grant_type'
	| 'unsupported_response_type'
	| 'access_denied'
	| 'temporarily_unavailable'
	| 'server_error';

/** An error of the authorize or token endpoint, for the app's developer. @internal */
export class OAuthRequestError extends Error {
	constructor(
		readonly error: OAuthErrorCode,
		readonly description: string,
	) {
		super(description);
		this.name = 'OAuthRequestError';
	}
}
