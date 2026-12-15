import { hashPassword, type Panel } from '@maxal_studio/kratosjs';
import { User } from './entities/User';

const DEV_EMAIL = 'admin@example.com';
const DEV_PASSWORD = 'password';

export interface AdminSeed {
	email: string;
	password: string;
	/** True when the development defaults are used (no ADMIN_SEED_* variable set). */
	defaults: boolean;
}

/**
 * The admin account to seed, from ADMIN_SEED_EMAIL / ADMIN_SEED_PASSWORD. Outside
 * production they default to admin@example.com / password. In production nothing is
 * seeded unless both are set (set them for the first deploy, then remove them).
 */
export function adminSeedCredentials(): AdminSeed | null {
	const email = process.env.ADMIN_SEED_EMAIL?.trim();
	const password = process.env.ADMIN_SEED_PASSWORD;
	if (process.env.NODE_ENV === 'production') {
		return email && password ? { email, password, defaults: false } : null;
	}
	return { email: email || DEV_EMAIL, password: password || DEV_PASSWORD, defaults: !email && !password };
}

/**
 * Create the admin user when it does not exist yet. An existing user is never changed.
 */
export async function seedAdminUser(panel: Panel): Promise<void> {
	const seed = adminSeedCredentials();
	if (!seed) {
		return;
	}

	const em = panel.getOrm().em.fork();
	if (await em.findOne(User, { email: seed.email })) {
		return;
	}

	const user = em.create(User, {
		firstname: 'Admin',
		email: seed.email,
		password: await hashPassword(seed.password),
		active: true,
		createdAt: new Date(),
	});
	em.persist(user);
	await em.flush();
	console.log(`👤 Seeded admin user ${seed.email}`);
}
