import { hashPassword, type Panel } from '@maxal_studio/kratosjs';
import { User } from './entities/User';

const DEV_EMAIL = 'admin@example.com';

export interface AdminSeed {
	email: string;
	password: string;
}

/**
 * The admin account to seed, from ADMIN_SEED_EMAIL / ADMIN_SEED_PASSWORD (`kratosjs new`
 * wrote a random password to .env). There is no built-in password: without
 * ADMIN_SEED_PASSWORD nothing is seeded, so a server started without NODE_ENV=production
 * never gets a known login. Outside production the email defaults to admin@example.com;
 * in production both must be set (set them for the first deploy, then remove them).
 */
export function adminSeedCredentials(): AdminSeed | null {
	const email = process.env.ADMIN_SEED_EMAIL?.trim();
	const password = process.env.ADMIN_SEED_PASSWORD;
	if (!password) return null;
	if (process.env.NODE_ENV === 'production') {
		return email ? { email, password } : null;
	}
	return { email: email || DEV_EMAIL, password };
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
