import { createHmac } from 'node:crypto';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { EntitySchema } from '@mikro-orm/core';
import { hashSync } from 'bcryptjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	AuthProvider,
	EmailAuthProvider,
	GitHubAuthProvider,
	Panel,
	entityUsers,
	oauth,
	password,
	sessionGuard,
	type KratosLogger,
} from '../src';
import { setLogger, consoleLogger } from '../src/http/logger';
import { resetAuthShimWarnings } from '../src/auth/shim';
import { InMemoryHttpAdapter, MemoryAuthStore, createTestClient, memoryUsers } from '../src/http/testing';
import { MediaSigner } from '../src/adapters/media/signing';
import { ALICE, OLD_SECRET, SECRET } from './authPanel';

/**
 * The 4.x shim (plan section 3, "Migration path"): real 4.x configs keep starting. Each row of
 * the plan's table has a test here, and every warning is given once.
 */
const User = new EntitySchema<any>({
	name: 'ShimUser',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		email: { type: 'string' },
		firstname: { type: 'string', nullable: true },
		password: { type: 'string', nullable: true },
		active: { type: 'boolean', default: true },
		tokenVersion: { type: 'number', default: 0 },
	} as any,
});

let warnings: string[] = [];
const logger: KratosLogger = {
	debug: () => undefined,
	info: () => undefined,
	warn: message => void warnings.push(message),
	error: () => undefined,
};

beforeEach(() => {
	warnings = [];
	resetAuthShimWarnings();
	setLogger(logger);
});

afterEach(() => {
	setLogger(consoleLogger);
});

const started: Panel[] = [];
afterEach(async () => {
	for (const panel of started.splice(0)) await panel.stop({ closeDatabase: true });
});

async function start4x(auth: Record<string, unknown>, seed = true) {
	const panel = Panel.make('admin')
		.httpAdapter(new InMemoryHttpAdapter())
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [User], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.auth(auth as any);
	started.push(panel);
	await panel.start(0);
	if (seed) {
		const em = panel.getEm().fork();
		em.create(User, { email: 'alice@example.com', firstname: 'Alice', password: hashSync('alice-password', 4) });
		em.create(User, { email: 'off@example.com', firstname: 'Off', password: hashSync('x', 4), active: false });
		await em.flush();
	}
	return panel;
}

describe('4.x auth config through the shim', () => {
	it('jwt.secret becomes the secret, with a one-time warning; expiries are ignored with a warning', async () => {
		const panel = await start4x({
			jwt: { secret: SECRET, accessTokenExpiry: '15m', refreshTokenExpiry: '7d' },
			userEntity: User,
		});
		expect(warnings.filter(w => w.includes('auth({ jwt: { secret } })'))).toHaveLength(1);
		expect(warnings.filter(w => w.includes('accessTokenExpiry'))).toHaveLength(1);
		// Same key derivation as 4.x
		const expected = createHmac('sha256', SECRET).update('kratosjs:key:2fa-secrets').digest();
		expect(panel.deriveKey('2fa-secrets').equals(expected)).toBe(true);
		// A second panel in the process does not warn again
		await start4x({ jwt: { secret: SECRET, accessTokenExpiry: '15m' }, userEntity: User }, false);
		expect(warnings.filter(w => w.includes('auth({ jwt: { secret } })'))).toHaveLength(1);
	});

	it('userEntity, userFields, canSignIn and extendUser map onto users.default', async () => {
		const panel = await start4x({
			jwt: { secret: SECRET },
			userEntity: User,
			userFields: { firstname: 'firstname' },
			canSignIn: (user: any) => user.active,
			extendUser: (user: any) => ({ initial: String(user.firstname ?? '').slice(0, 1) }),
		});
		const client = createTestClient(panel);
		const session = await client.login({ email: 'ALICE@example.com', password: 'alice-password' });
		expect(session.user).toMatchObject({ id: '1', email: 'alice@example.com', name: 'Alice', initial: 'A' });
		expect(panel.auth().getGuard('admin')).toMatchObject({ kind: 'session', users: 'default' });
		expect(panel.auth().getPanelGuard()).toBe('admin');
		await expect(createTestClient(panel).login({ email: 'off@example.com', password: 'x' })).rejects.toThrow(/403/);
	});

	it('serializeUser replaces the public user', async () => {
		const panel = await start4x({
			jwt: { secret: SECRET },
			userEntity: User,
			serializeUser: (user: any) => ({ id: String(user.id), email: user.email, name: 'custom' }),
		});
		const session = await createTestClient(panel).login({ email: 'alice@example.com', password: 'alice-password' });
		expect(session.user).toEqual({ id: '1', email: 'alice@example.com', name: 'custom' });
	});

	it('getUserById becomes findById (it returns the public user)', async () => {
		const panel = await start4x({
			jwt: { secret: SECRET },
			userEntity: User,
			getUserById: async (id: string) => ({ id, email: 'from-getUserById@example.com' }),
		});
		const client = createTestClient(panel);
		await client.login({ email: 'alice@example.com', password: 'alice-password' });
		const me = await client.get<any>('/auth/me');
		expect(me.body.user).toEqual({ id: '1', email: 'from-getUserById@example.com' });
	});

	it('verifyPassword replaces the bcrypt check', async () => {
		const panel = await start4x({
			jwt: { secret: SECRET },
			userEntity: User,
			verifyPassword: async (plain: string) => plain === 'master-key',
		});
		const session = await createTestClient(panel).login({ email: 'alice@example.com', password: 'master-key' });
		expect(session.status).toBe(200);
	});

	it('providers: [new EmailAuthProvider()] becomes password() (named "email"), with a warning', async () => {
		const panel = await start4x({
			jwt: { secret: SECRET },
			userEntity: User,
			providers: [new EmailAuthProvider()],
		});
		const res = await createTestClient(panel).get<any>('/auth/providers');
		expect(res.body.providers).toEqual([
			expect.objectContaining({ name: 'email', type: 'credentials', label: 'Sign in with Email' }),
		]);
		await createTestClient(panel).login({
			provider: 'email',
			email: 'alice@example.com',
			password: 'alice-password',
		});
		expect(warnings.filter(w => w.includes('EmailAuthProvider'))).toHaveLength(1);
	});

	it('EmailAuthProvider({ validateCredentials }) keeps the function', async () => {
		const panel = await start4x({
			jwt: { secret: SECRET },
			userEntity: User,
			providers: [
				new EmailAuthProvider({
					validateCredentials: async (email: string, password: string) =>
						email === 'outside@example.com' && password === 'pw' ? { id: 1, email } : null,
				}),
			],
		});
		const session = await createTestClient(panel).login({ email: 'outside@example.com', password: 'pw' });
		expect(session.user).toMatchObject({ id: '1', email: 'outside@example.com' });
	});

	it('a custom credentials AuthProvider runs as a sign-in method', async () => {
		class PinProvider extends AuthProvider {
			constructor() {
				super({ name: 'pin', label: 'PIN' });
			}
			async authenticate(credentials: any) {
				return credentials.pin === '4242' ? { id: 7, email: 'pin@example.com' } : null;
			}
		}
		const panel = Panel.make('admin')
			.httpAdapter(new InMemoryHttpAdapter())
			.adminClient(false)
			.auth({
				jwt: { secret: SECRET },
				providers: [new PinProvider()],
				getUserById: async (id: string) => (id === '7' ? { id, email: 'pin@example.com' } : null),
				store: new MemoryAuthStore(),
			} as any);
		started.push(panel);
		await panel.start(0);
		const client = createTestClient(panel);
		const session = await client.login({ provider: 'pin', pin: '4242' });
		expect(session.user).toMatchObject({ id: '7' });
		expect((await client.get<any>('/auth/me')).body.user).toEqual({ id: '7', email: 'pin@example.com' });
	});

	it('GitHubAuthProvider throws with a pointer to oauth.github()', () => {
		const github = new GitHubAuthProvider({
			clientId: 'id',
			clientSecret: 'secret',
			redirectUri: 'http://localhost/cb',
			baseUrl: 'http://localhost',
			findUser: async () => null,
		});
		expect(() =>
			Panel.make('x').auth({ jwt: { secret: SECRET }, userEntity: User, providers: [github] } as any),
		).toThrow(/oauth\.github\(\{ link, onNewIdentity \}\)/);
	});

	it('userFields.sessionVersion throws', () => {
		expect(() =>
			Panel.make('x').auth({
				jwt: { secret: SECRET },
				userEntity: User,
				userFields: { sessionVersion: 'tokenVersion' },
			} as any),
		).toThrow(/sessionVersion.*removed in 5\.0/);
	});

	it('loginAttempts reaches the default password() method', async () => {
		const panel = await start4x({
			jwt: { secret: SECRET },
			userEntity: User,
			loginAttempts: { perIdentifier: 2 },
		});
		const client = createTestClient(panel);
		await client.csrfToken();
		const attempt = () =>
			client.post('/auth/login', { provider: 'password', email: 'x@example.com', password: 'no' });
		expect((await attempt()).status).toBe(401);
		expect((await attempt()).status).toBe(401);
		expect((await attempt()).status).toBe(429);
	});

	it('challengeAttempts and oauthRedirectOrigins keep their names', () => {
		const panel = Panel.make('x').auth({
			secret: SECRET,
			users: { default: memoryUsers([ALICE]) },
			challengeAttempts: { perChallenge: 2 },
			oauthRedirectOrigins: ['https://app.example.com'],
			store: new MemoryAuthStore(),
		});
		expect(panel.auth()).toBeDefined();
	});

	it('refuses 4.x user options next to users', () => {
		expect(() =>
			Panel.make('x').auth({ secret: SECRET, users: { default: memoryUsers([ALICE]) }, userEntity: User } as any),
		).toThrow(/cannot be combined/);
	});
});

describe('secrets: rotation and derived keys (Gamnoid #14)', () => {
	it('verifies sessions made with a previous secret', async () => {
		const store = new MemoryAuthStore();
		const users = memoryUsers([ALICE]);
		const make = (secret: string | string[]) => {
			const panel = Panel.make('admin')
				.httpAdapter(new InMemoryHttpAdapter())
				.adminClient(false)
				.auth({
					secret,
					users: { admins: users },
					guards: { admin: sessionGuard({ users: 'admins' }) },
					store,
				});
			panel.route('get', '/whoami', { auth: 'required' }, (req, reply) => reply.json({ id: req.auth!.user.id }));
			started.push(panel);
			return panel;
		};
		const before = make(OLD_SECRET);
		await before.start(0);
		const client = createTestClient(before);
		await client.login({ email: ALICE.email, password: 'alice-password' });
		const cookie = client.cookie('kratos_admin_session')!;
		await before.stop();

		const rotated = make([SECRET, OLD_SECRET]);
		await rotated.start(0);
		const port = rotated.getHttpAdapter()!.getPort();
		const res = await fetch(`http://127.0.0.1:${port}/whoami`, {
			headers: { Cookie: `kratos_admin_session=${cookie}` },
		});
		expect(res.status).toBe(200);
		expect(rotated.deriveKey('x').equals(createHmac('sha256', SECRET).update('kratosjs:key:x').digest())).toBe(
			true,
		);
		expect(rotated.deriveKeys('x')).toHaveLength(2);
		await rotated.stop();

		const dropped = make(SECRET);
		await dropped.start(0);
		const after = await fetch(`http://127.0.0.1:${dropped.getHttpAdapter()!.getPort()}/whoami`, {
			headers: { Cookie: `kratos_admin_session=${cookie}` },
		});
		expect(after.status).toBe(401);
	});

	it('media URLs signed with a previous secret still verify', () => {
		const old = MediaSigner.derive(OLD_SECRET, 'media-private-files');
		const signature = old.sign('payload');
		expect(MediaSigner.derive([SECRET, OLD_SECRET], 'media-private-files').verify('payload', signature)).toBe(true);
		expect(MediaSigner.derive(SECRET, 'media-private-files').verify('payload', signature)).toBe(false);
	});

	it('refuses a weak secret in production (a warning otherwise)', () => {
		const env = process.env.NODE_ENV;
		try {
			Panel.make('x').auth({
				secret: 'short',
				users: { default: memoryUsers([ALICE]) },
				store: new MemoryAuthStore(),
			});
			expect(warnings.some(w => w.includes('auth({ secret }) is 5 characters'))).toBe(true);
			process.env.NODE_ENV = 'production';
			expect(() =>
				Panel.make('x').auth({
					secret: 'short',
					users: { default: memoryUsers([ALICE]) },
					store: new MemoryAuthStore(),
				}),
			).toThrow(/auth\(\{ secret \}\) is 5 characters/);
		} finally {
			process.env.NODE_ENV = env;
		}
	});
});

describe('start() rules', () => {
	const env = process.env.NODE_ENV;
	afterEach(() => {
		process.env.NODE_ENV = env;
	});

	it('refuses production without auth() unless panel.auth(false)', async () => {
		process.env.NODE_ENV = 'production';
		const open = Panel.make('admin').httpAdapter(new InMemoryHttpAdapter()).adminClient(false);
		await expect(open.start(0)).rejects.toThrow(/panel\.auth\(false\)/);
		const declared = Panel.make('admin').httpAdapter(new InMemoryHttpAdapter()).adminClient(false).auth(false);
		started.push(declared);
		await declared.start(0); // no throw
	});

	it('refuses MemoryAuthStore outside development and test', async () => {
		process.env.NODE_ENV = 'production';
		const panel = Panel.make('admin')
			.httpAdapter(new InMemoryHttpAdapter())
			.adminClient(false)
			.auth({ secret: SECRET, users: { default: memoryUsers([ALICE]) }, store: new MemoryAuthStore() });
		await expect(panel.start(0)).rejects.toThrow(/MemoryAuthStore.*tests and development/);
	});

	it('warns at a production start about an OAuth method without redirectUri (wave 6)', async () => {
		process.env.NODE_ENV = 'production';
		// A store that is not a MemoryAuthStore instance (production refuses that one)
		const store = new Proxy(new MemoryAuthStore(), { getPrototypeOf: () => Object.prototype });
		const panel = Panel.make('admin')
			.httpAdapter(new InMemoryHttpAdapter())
			.adminClient(false)
			.auth({
				secret: SECRET,
				users: { default: memoryUsers([ALICE]) },
				store,
				methods: [
					password(),
					oauth.google({ clientId: 'id', clientSecret: 'secret' }),
					oauth.github({
						name: 'gh',
						clientId: 'id',
						clientSecret: 'secret',
						redirectUri: 'https://app.example/cb',
					}),
				],
			});
		started.push(panel);
		await panel.start(0);
		const oauthWarnings = warnings.filter(w => w.includes('redirectUri'));
		expect(oauthWarnings).toHaveLength(1);
		expect(oauthWarnings[0]).toMatch(/"google".*Host/);
	});

	it('needs panel.orm() for the auth tables (describeOrmNeeds counts schema contributions)', async () => {
		const panel = Panel.make('admin')
			.httpAdapter(new InMemoryHttpAdapter())
			.adminClient(false)
			.auth({ secret: SECRET, users: { default: entityUsers({ entity: User }) } });
		await expect(panel.start(0)).rejects.toThrow(
			/panel\.orm\(.*panel\.auth\(\) \(its sessions and tokens tables\)/,
		);
	});

	it('keeps sessions in the database by default (MikroORM store)', async () => {
		const panel = await start4x({ jwt: { secret: SECRET }, userEntity: User });
		const client = createTestClient(panel);
		await client.login({ email: 'alice@example.com', password: 'alice-password' });
		const em = panel.getEm().fork();
		const rows = await em.getConnection().execute('select count(*) as n from kratos_sessions');
		expect(Number(rows[0].n)).toBe(1);
	});
});

describe('review (G1b)', () => {
	it('maps jwt.cookie.sameSite onto the panel guard', async () => {
		const panel = await start4x({ jwt: { secret: SECRET, cookie: { sameSite: 'lax' } }, userEntity: User });
		const session = await createTestClient(panel).login({ email: 'alice@example.com', password: 'alice-password' });
		const line = session.headers.getSetCookie().find(value => value.startsWith('kratos_admin_session='));
		expect(line).toMatch(/SameSite=Lax/);
	});

	it('ends sessions on the MikroORM store (sqlite): revokeSessions, logout everywhere, rotation', async () => {
		const panel = await start4x({ jwt: { secret: SECRET }, userEntity: User });
		const count = async () => {
			const rows = await panel
				.getEm()
				.fork()
				.getConnection()
				.execute('select count(*) as n from kratos_sessions');
			return Number(rows[0].n);
		};
		const signIn = async () => {
			const client = createTestClient(panel);
			await client.login({ email: 'alice@example.com', password: 'alice-password' });
			return client;
		};
		const id = (await (await signIn()).get<{ user: { id: string } }>('/auth/me')).body.user.id;

		// revokeSessions: every session of the user, on the next request
		const a = await signIn();
		const b = await signIn();
		expect((await a.get('/auth/me')).status).toBe(200);
		expect(await count()).toBe(3);
		await panel.auth().revokeSessions({ id });
		expect(await count()).toBe(0);
		expect((await a.get('/auth/me')).status).toBe(401);
		expect((await b.get('/auth/me')).status).toBe(401);

		// logout { everywhere }: the other browser is signed out too
		const c = await signIn();
		const d = await signIn();
		expect((await c.post('/auth/logout', { everywhere: true })).status).toBe(200);
		expect((await d.get('/auth/me')).status).toBe(401);
		expect(await count()).toBe(0);

		// a second sign-in in one browser replaces its session (a new id; the old row is gone)
		const e = await signIn();
		const first = e.cookie('kratos_admin_session');
		await e.login({ email: 'alice@example.com', password: 'alice-password' });
		expect(e.cookie('kratos_admin_session')).not.toBe(first);
		expect(await count()).toBe(1);
		const old = await fetch(`${e.baseUrl}/kratosjs/api/auth/me`, {
			headers: { Cookie: `kratos_admin_session=${first}` },
		});
		await old.arrayBuffer();
		expect(old.status).toBe(401);
	});
});
