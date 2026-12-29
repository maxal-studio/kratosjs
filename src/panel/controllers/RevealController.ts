import { Panel } from '../../Panel';
import type { KratosReply, KratosRequest } from '../../http/types';
import type { RegisteredResource } from '../types';
import type { ResolvedReveal } from '../../resource/mask';
import { ForbiddenError, NotFoundError, TooManyRequestsError, UnauthorizedError } from '../../http/HttpError';
import { handleError } from '../../http/errors';
import { t } from '../../i18n/serverT';
import { checkOperationAccess } from '../access';
import { fieldsShownTo, filterRecordFor } from '../recordAccess';
import { primaryKeyOf, storedKeyOf } from '../rowKey';
import { optionsContextOf } from '../perRequestOptions';
import { SchemaValidator } from '../../validators/SchemaValidator';
import { getPanelResource } from './utils';

/**
 * `POST /:resource/reveal { id, field, formData? }` → `{ value, expiresIn }`: the value behind a mask
 * (`static maskedFields`), for a user who may see it. Nothing is stored: the admin page shows
 * the value for `expiresIn` seconds and forgets it.
 */
export class RevealController {
	constructor(private readonly panel: Panel) {}

	async handleReveal(req: KratosRequest, reply: KratosReply): Promise<void> {
		const registered = getPanelResource(req);
		reply.header('Cache-Control', 'no-store');
		try {
			const { id, field: asked, formData: sent } = (req.body ?? {}) as Record<string, unknown>;
			const denied = () => new ForbiddenError(t('core:record.reveal_denied'), { code: 'reveal_denied' });
			// Every reveal is somebody's: a panel without auth() reveals nothing
			const auth = this.panel.getAuthService();
			if (!auth) throw denied();
			if (!req.auth || !req.authUser) throw new UnauthorizedError(t('core:auth.unauthorized_no_token'));

			const access = await checkOperationAccess(this.panel, registered, 'read', req.authUser);
			if (!access.allowed) throw new ForbiddenError(access.message);

			const { masking } = this.panel;
			// The page asks by the name its row carries, which the ORM may serialize differently
			const field = typeof asked === 'string' ? masking.fieldFor(registered, asked) : undefined;
			const reveal = field === undefined ? undefined : masking.revealOf(registered, field);
			if (field === undefined || !reveal) throw denied();
			if (!(await masking.mayReveal(registered, field, req.authUser))) throw denied();
			// They must see the field at all: in their form, or as a column of their table
			const resource = this.panel.createResourceInstance(registered);
			const visible = await fieldsShownTo(this.panel, registered, resource, req.authUser);
			if (!masking.namesFor(registered, field).some(name => visible.has(name))) throw denied();
			if (reveal.freshAuth) await auth.assertFreshAuth(req, reveal.freshAuth);

			if ((typeof id !== 'string' && typeof id !== 'number') || id === '') {
				throw new NotFoundError(t('core:record.not_found'));
			}
			// What it asks for first; a mistake there costs no reveal
			const form = await masking.revealForm(reveal, optionsContextOf(req));
			const formData = form
				? SchemaValidator.validateCreate(
						form,
						typeof sent === 'object' && !Array.isArray(sent) ? { ...sent } : {},
					)
				: {};
			// Counted before the record is read: a guess at an id costs a reveal too
			await this.count(registered, field, reveal, req);

			// The record this user may open: the resource's scope, its find hooks, then dataFilter
			const stored = await resource.findById(id);
			if (!stored) throw new NotFoundError(t('core:record.not_found'));
			const record = await filterRecordFor(this.panel, registered, stored, 'findById', req.authUser);
			if (!record) throw new ForbiddenError(t('core:record.access_denied_view'));
			const name = masking.rowNameIn(registered, field, record);
			// A dataFilter that takes the field away hides it from this user
			if (name === undefined) throw denied();

			// The audit is written first: when it fails, nothing is shown
			// (with the record's own key: the database accepts other spellings of an id, `01` for 1)
			const key = storedKeyOf(stored, primaryKeyOf(registered.adapter)) ?? id;
			await resource.runOnReveal(field, stored, String(key), formData);
			reply.json({ value: record[name] ?? null, expiresIn: reveal.ttlSeconds });
		} catch (error) {
			handleError(reply, error);
		}
	}

	/** One reveal more for this user, in every window; over a limit: 429. */
	private async count(
		registered: RegisteredResource,
		field: string,
		reveal: ResolvedReveal,
		req: KratosRequest,
	): Promise<void> {
		// The auth store counts for every instance of the app
		const { counters } = this.panel.getAuthService()!.getStore();
		const { userSource, user } = req.auth!;
		const key = JSON.stringify([userSource, String(user.id), registered.resourceClass.getSlug(), field]);
		for (const { max, windowSeconds } of reveal.limits) {
			const entry = await counters.increment(`reveal:${windowSeconds}:${key}`, windowSeconds * 1000);
			if (entry.count > max) {
				throw new TooManyRequestsError(t('core:record.reveal_limit'), {
					code: 'reveal_limit',
					retryAfter: Math.max(1, (entry.resetAt - Date.now()) / 1000),
				});
			}
		}
	}
}
