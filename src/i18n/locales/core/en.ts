// Core SERVER framework strings (English). Namespace: `core`.
//
// These are framework-originated strings the BACKEND emits — controller
// fallbacks, access/permission messages, and validation messages (filled in by
// the validation engine; see `src/validation/messages.ts`). The React package
// ships its own separate `core` catalog for UI chrome (buttons, loading, etc.).
//
// Authored as a `.ts` module (not JSON) because tsc does not copy `.json` into
// `dist`. App/plugin catalogs may be JSON or TS — they're imported objects.

import { defaultValidationMessages } from '../../../validation/messages';

const en = {
	// Generic action results (CrudController fallbacks).
	'action.completed': 'Action completed successfully',
	'action.failed': 'Action failed',
	'action.name_required': 'Action name is required',
	'action.data_required': 'Action data is required',
	'action.handler_not_found': 'Action handler "{action}" not found',
	'action.no_permission': 'You do not have permission to perform this action',
	'action.no_permission_bulk': 'You do not have permission to act on these records',
	'action.no_valid_records': 'No valid records found',
	'action.not_available': 'This action is not available for this record',
	'action.records_required': 'Select the records to run this action on',

	// Records / access.
	'record.not_found': 'Record not found',
	'record.access_denied_view': 'Access denied to view this record',
	'record.access_denied_update': 'Access denied to update this record',
	'record.access_denied_delete': 'Access denied to delete one of these records',
	'record.read_only': 'These records are read-only',
	'record.created': 'Record created successfully',
	'record.updated': 'Record updated successfully',
	'record.deleted': 'Record deleted successfully',
	'request.ids_required': 'ids array is required',

	// Export.
	'export.no_exporter': 'No exporter registered for format "{format}"',
	'export.no_permission': 'You do not have permission to export this resource',
	'export.disabled': 'This table cannot be exported',
	'export.action_required': 'Name the export action for the "{format}" export',

	// Access.
	'access.operation_disabled': '{operation} operation is disabled for this resource',

	// Relations.
	'relation.not_found': 'Relation not found',
	'relation.related_not_found': 'Related resource not found',
	'relation.update_unsupported':
		'Update relation not supported. Update the related record directly using its resource endpoint.',

	// Media.
	'media.no_permission_manage': 'You do not have permission to manage media for this resource',
	'media.file_required': 'File data is required',
	'media.no_permission_upload': 'You do not have permission to upload this file',
	'media.adapter_not_found': 'Media adapter not found',
	'media.invalid_field_value': 'Upload the file again: the file is not one you uploaded',
	'media.key_required': 'File key is required',
	'media.no_permission_delete': 'You do not have permission to delete this file',
	'media.deleted': 'File deleted successfully',

	// Pages.
	'page.not_found': 'Page "{slug}" not found',
	'page.access_denied': 'Access denied to this page',
	'page.block_not_found': 'Form "{block}" not found on this page',
	'page.form_submitted': 'Submitted',

	// Resource resolution.
	'resource.not_found': 'Resource "{slug}" not found',

	// Auth flow.
	'auth.request_failed': 'Authentication failed',
	'auth.login_failed': 'Sign-in failed',
	'auth.invalid_credentials': 'Invalid credentials',
	'auth.challenge_expired': 'This sign-in step has expired. Go back and sign in again.',
	'auth.challenge_locked': 'Too many wrong answers. Go back and sign in again.',
	'auth.challenge_wait': 'Too many wrong answers. Try again in {minutes, plural, one {# minute} other {# minutes}}.',
	'auth.verification_failed': 'Verification failed. Check what you entered and try again.',
	'auth.too_many_attempts': 'Too many attempts. Sign in again later.',
	'auth.provider_required': 'Provider name is required',
	'auth.challenge_fields_required': 'The challenge type is required',
	'auth.no_token': 'Not signed in',
	'auth.logged_out': 'Logged out successfully',
	'auth.missing_oauth_params': 'Missing code or state parameter',
	'auth.invalid_state': 'Invalid state parameter',
	'auth.cross_site_request': 'Request from another site refused.',
	'auth.account_disabled': 'This account cannot sign in.',
	'auth.invalid_redirect': 'Invalid redirect address',
	'auth.oauth_failed': 'OAuth authentication failed',
	'auth.unauthorized_no_token': 'Unauthorized: sign in first',
	'auth.session_rotated': 'This session was just renewed: try again',
	'auth.unauthorized_invalid_token': 'Unauthorized: the session or token is invalid or has expired',
	'auth.csrf_mismatch': 'CSRF token mismatch',
	'auth.unknown_guard': 'Unknown guard "{guard}"',
	'auth.missing_ability': 'This token may not do that.',
	'auth.credentials_required': 'Enter your email and password.',
	'auth.password_too_long': 'This password is too long (72 bytes at most).',
	'auth.token_name_required': 'A token needs a name.',
	'auth.token_wrong_source': 'This token guard does not take users of that kind.',
	'auth.token_user_missing': 'No such user.',
	'auth.token_bad_abilities': 'Abilities must be a list of names.',
	'auth.token_abilities_not_held': 'A token cannot grant abilities it does not hold.',
	'auth.token_expiry_required': 'A token needs an expiry.',
	'auth.token_lifetime_too_long': 'This token would live longer than the guard allows.',
	'auth.too_many_tokens': 'You hold {max} tokens already: revoke one first.',
	'auth.email_required': 'Enter your email address.',
	'auth.email_invalid': 'This is not an email address.',
	'auth.code_required': 'Enter your email and the code we sent you.',
	'auth.invalid_code': 'This code is wrong or has expired.',
	'auth.code_locked': 'Too many wrong codes. Ask for a new one later.',
	'auth.invalid_reset_token': 'This link is wrong, used or expired. Ask for a new one.',
	'auth.password_too_short': 'Use at least {min} characters.',
	'auth.email_in_use': 'Another account uses this email.',
	'auth.not_a_sign_in_method': 'This method does not sign in.',
	'auth.oauth_use_start': 'Sign in with this provider from its button.',
	'auth.fresh_auth_required': 'Confirm it is you to continue.',
	'auth.enrolment_required': 'Set up the required sign-in method (two-factor) first.',
	'auth.confirm_method_required': 'Choose how to confirm it is you.',
	'auth.confirm_method_unknown': 'Unknown confirmation method "{method}".',
	'auth.confirm_method_unavailable': 'You cannot confirm with "{method}".',
	'auth.confirm_use_start':
		'Confirm with "{method}" through POST /auth/confirm/start: it signs you in again at the provider.',
	'auth.identity_not_found': 'No sign-in of this provider is linked to your account.',
	'auth.last_sign_in_method': 'This is the only way you can sign in. Set a password or link another provider first.',
	'auth.route_not_available': 'This sign-in route is not enabled.',

	// Validation messages (shared shape with the client; rendered via `t()`).
	...defaultValidationMessages,
	'record.deleted_count': '{count} record(s) deleted successfully',
	'auth.provider_not_found': 'Provider "{provider}" not found',
	'auth.provider_no_oauth': 'Provider "{provider}" does not support OAuth',
	'auth.provider_no_oauth_callback': 'Provider "{provider}" does not support OAuth callback',
	'search.failed': 'Failed to perform global search',
};

export default en;
export type CoreCatalog = typeof en;
