import { hashPassword, type ResourceHooks, type HookContext, type RevealEvent } from '@maxal_studio/kratosjs';

const capitalize = (str: string | undefined): string => {
	if (!str || typeof str !== 'string') return str || '';
	return str.charAt(0).toUpperCase() + str.slice(1).toLowerCase();
};

export const userHooks: ResourceHooks = {
	beforeCreate: [
		async (ctx: HookContext) => {
			const data = ctx.input.data?.[0];
			if (!data) return;

			if (data.firstname) {
				data.firstname = capitalize(data.firstname);
			}
			if (data.lastname) {
				data.lastname = capitalize(data.lastname);
			}
		},
	],
	beforeUpdate: [
		async (ctx: HookContext) => {
			const data = ctx.input.data?.[0];
			if (!data) return;

			if (data.firstname) {
				data.firstname = capitalize(data.firstname);
			}
			if (data.lastname) {
				data.lastname = capitalize(data.lastname);
			}
		},
	],
	// Hash the password AFTER validation, so length rules (e.g. min/max) check the
	// raw password the user typed — not the 60-char bcrypt hash. This handler runs
	// for both create and update. On update, an empty password is dropped so it
	// doesn't overwrite the stored hash.
	afterValidate: [
		async (ctx: HookContext) => {
			const data = ctx.input.data?.[0];
			if (!data) return;

			if (data.password) {
				data.password = await hashPassword(data.password);
			} else {
				delete data.password;
			}
		},
	],
	// Runs before a masked value is shown; the answer waits for it. A real app writes a row to
	// its audit table here (or adds the logging plugin): never the value itself
	onReveal: [
		(event: RevealEvent) => {
			console.log(
				`👁  ${event.user.email} looked at "${event.field}" of user ${event.recordId} (${event.ip}): ${event.formData.reason}`,
			);
		},
	],
};
