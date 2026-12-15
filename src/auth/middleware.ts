import type { KratosMiddleware, KratosRequest } from '../http/types';
import { AuthManager, sendAuthError } from './AuthManager';
import { ForbiddenError, UnauthorizedError } from '../http/HttpError';
import { sendError } from '../http/errors';
import { t } from '../i18n/serverT';
import { isCrossSiteWrite, trustedOriginsOf } from '../http/crossSite';

/**
 * Extract the token from the request (Authorization header or access-token cookie). A
 * cookie on a write another site made the browser send is not used (CSRF): `crossSite`.
 */
function extractToken(req: KratosRequest): { token: string | null; crossSite?: boolean } {
	// Try Authorization header first
	const authHeader = req.header('authorization');
	if (authHeader && authHeader.startsWith('Bearer ')) {
		return { token: authHeader.substring(7) };
	}

	// Try cookie
	const cookie = req.cookies['kratosjs_access_token'];
	if (cookie) {
		if (isCrossSiteWrite(req, trustedOriginsOf(req))) return { token: null, crossSite: true };
		return { token: cookie };
	}

	return { token: null };
}

/**
 * Authentication pipeline step - requires a valid token.
 * Attaches the user to req.authUser; responds 401 (without continuing) otherwise.
 */
export function authMiddleware(authManager: AuthManager): KratosMiddleware {
	return async (req, reply, next) => {
		// Guard ONLY the token validation: errors thrown downstream (controllers)
		// must propagate to the pipeline's handleError, not become a 401 here.
		try {
			const { token, crossSite } = extractToken(req);
			if (crossSite) {
				const error = new ForbiddenError(t('core:auth.cross_site_request'), { code: 'cross_site_request' });
				sendError(reply, error, req, { legacyErrorField: true });
				return;
			}
			if (!token) {
				const error = new UnauthorizedError(t('core:auth.unauthorized_no_token'), {
					code: 'missing_credentials',
				});
				sendError(reply, error, req, { legacyErrorField: true });
				return;
			}

			const user = await authManager.getCurrentUser(token);
			if (!user) {
				const error = new UnauthorizedError(t('core:auth.unauthorized_invalid_token'), {
					code: 'invalid_token',
				});
				sendError(reply, error, req, { legacyErrorField: true });
				return;
			}

			req.authUser = user;
		} catch (error: any) {
			sendAuthError(reply, error, 401, 'core:auth.request_failed');
			return;
		}

		await next();
	};
}

/**
 * Optional authentication step - attaches the user when the token is valid,
 * but never blocks the request.
 */
export function optionalAuthMiddleware(authManager?: AuthManager): KratosMiddleware {
	return async (req, _reply, next) => {
		try {
			if (authManager) {
				const { token } = extractToken(req);
				if (token) {
					const user = await authManager.getCurrentUser(token);
					if (user) {
						req.authUser = user;
					}
				}
			}
		} catch {
			// Silently fail - optional auth
		}
		await next();
	};
}
