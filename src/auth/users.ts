/**
 * User sources (plan section 3, "Concepts"): where a kind of user lives. A guard is bound to
 * one source, and a user is always addressed as `(userSource, userId)`, so an admin and a
 * player with the same id never meet.
 *
 * - `entityUsers({ entity, ... })`: users in a MikroORM entity (the default).
 * - `memoryUsers([...])`: users in memory, for tests and adapter packages (no database).
 * - A source of your own implements {@link UserSource}.
 */
import { hashSync } from 'bcryptjs';
import { raw } from '@mikro-orm/core';
import type {
	AuthUser,
	ExtendUser,
	ResolvedUserFieldMap,
	SerializeUser,
	SerializeUserContext,
	UserFieldMap,
} from './types.js';
import { defaultSerializeUser } from './serializeUser.js';
import { withNormalizedRole } from './normalizeRole.js';
import { verifyPassword as bcryptVerify } from './password.js';
import { primaryKeyWhere } from '../orm/primaryKey.js';

/** What a user source gets from the panel when `auth()` binds it. */
export interface UserSourceContext {
	/** The source's name (its key in `auth({ users })`). */
	name: string;
	/** The request's EntityManager (a fork outside requests). */
	getEm: () => any;
	getDriverKind: () => 'mongo' | 'sql';
	resolveMediaUrl: (value: unknown) => Promise<string | undefined>;
}

/** A user source bound to a panel: what guards and sign-in methods call. */
export interface BoundUserSource {
	readonly name: string;
	/** Load a user by id (the raw entity), or null when there is none. */
	findById(id: string): Promise<unknown | null>;
	/**
	 * Find a user for a password sign-in by email, compared case-insensitively, with the
	 * password field loaded (even when it is `lazy`). Sources without passwords leave it out.
	 */
	findForSignIn?(email: string): Promise<unknown | null>;
	/** The stored password hash of a user `findForSignIn` returned. */
	passwordHashOf?(user: unknown): string | null | undefined;
	/** Store a new hash (sign-in rehashes a hash of a lower bcrypt cost; a password reset sets one). */
	setPasswordHash?(user: unknown, hash: string): Promise<void>;
	/** Store a new email (a confirmed email change: `passwordReset()`). */
	setEmail?(user: unknown, email: string): Promise<void>;
	/** `false`: `password()` never rehashes this source's hashes (test users keep cheap hashes). */
	readonly rehash?: boolean;
	/** A custom password check (not bcrypt): no rehashing then. */
	verifyPassword?: (plain: string, hash: string | undefined | null) => Promise<boolean>;
	/** Whether the user may sign in now (checked on sign-in and on every request). */
	canSignIn(user: unknown): Promise<boolean>;
	/** The public user (`serializeUser` + `extendUser`, role normalized). */
	serialize(user: unknown): Promise<AuthUser>;
	/** The user's id as a string. */
	idOf(user: unknown): string;
	/** The entity class, when the users are an entity (deleting a row forgets its sessions). */
	readonly entity?: unknown;
	/**
	 * `findById` already returns the public user (a 4.x `getUserById`): it is used as it is,
	 * and `canSignIn` is up to it. @internal
	 */
	readonly foundIsSerialized?: boolean;
}

const USER_SOURCE = Symbol.for('kratosjs.userSource');

/** A user source definition, bound by `panel.auth()`. */
export interface UserSource {
	readonly [USER_SOURCE]: true;
	/** Reads users through the panel's ORM (`entityUsers({ entity })`): start() needs `panel.orm()`. */
	readonly requiresOrm?: boolean;
	bind(ctx: UserSourceContext): BoundUserSource;
}

/** Whether `value` is a user source definition. */
export function isUserSource(value: unknown): value is UserSource {
	return !!value && typeof value === 'object' && (value as any)[USER_SOURCE] === true;
}

/** Build a user source of your own (see {@link BoundUserSource}). */
export function defineUserSource(bind: (ctx: UserSourceContext) => Omit<BoundUserSource, 'name'>): UserSource {
	return {
		[USER_SOURCE]: true,
		bind: ctx => ({ ...bind(ctx), name: ctx.name }) as BoundUserSource,
	};
}

/** Field-name defaults: email, password, firstname, lastname, profileMediaImage, role. */
export function resolveUserFields(fields?: UserFieldMap): ResolvedUserFieldMap {
	return {
		email: fields?.email ?? 'email',
		password: fields?.password ?? 'password',
		firstname: fields?.firstname ?? 'firstname',
		lastname: fields?.lastname ?? 'lastname',
		image: fields?.image ?? 'profileMediaImage',
		role: fields?.role ?? 'role',
	};
}

/** `serializeUser` (or the default) with `extendUser` merged over it, role normalized. */
export function composeSerializer(serializeUser?: SerializeUser, extendUser?: ExtendUser): SerializeUser {
	const base = serializeUser ?? defaultSerializeUser;
	return async (user, ctx) => {
		const serialized = await base(user, ctx);
		const extra = extendUser ? await extendUser(user, ctx) : undefined;
		return withNormalizedRole({ ...serialized, ...(extra ?? {}) });
	};
}

export interface EntityUsersOptions {
	/** The MikroORM entity holding the users. */
	entity: unknown;
	/** Property names on the entity (defaults: email, password, firstname, lastname, profileMediaImage, role). */
	fields?: UserFieldMap;
	/** Whether a user may sign in (e.g. `user => user.active`), on sign-in and on every request. */
	canSignIn?: (user: any) => boolean | Promise<boolean>;
	/** Replace how a user becomes the public user (default: id, email, name, avatarUrl). */
	serializeUser?: SerializeUser;
	/** Extra public fields merged over the serialized user (e.g. `{ role: user.role }`). */
	extendUser?: ExtendUser;
	/** Load a user by id yourself (the raw entity). Default: a primary-key `findOne`. */
	findById?: (id: string, ctx: SerializeUserContext) => Promise<any | null>;
	/** A password check other than bcrypt (no rehashing then). */
	verifyPassword?: (plain: string, hash: string | undefined | null) => Promise<boolean>;
	/** @internal The 4.x `getUserById`: returns the public user. */
	getSerializedUserById?: (id: string) => Promise<AuthUser | null>;
}

/** Escape a string for a MongoDB regular expression. */
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Users stored in a MikroORM entity.
 *
 * ```ts
 * users: { admins: entityUsers({ entity: User, canSignIn: user => user.active }) }
 * ```
 *
 * A password sign-in looks the email up case-insensitively (the exact lowercased value first,
 * then `lower(column)`), and loads the password field even when it is `lazy: true`
 * (Gamnoid #28).
 */
export function entityUsers(options: EntityUsersOptions): UserSource {
	if (!options?.entity && !options?.getSerializedUserById) {
		throw new Error('[kratosjs] entityUsers({ entity }) needs the user entity.');
	}
	return {
		[USER_SOURCE]: true,
		requiresOrm: !!options.entity,
		bind(ctx) {
			const fields = resolveUserFields(options.fields);
			const serializeCtx: SerializeUserContext = {
				fields,
				resolveMediaUrl: ctx.resolveMediaUrl,
				getEm: ctx.getEm,
			};
			const serializer = composeSerializer(options.serializeUser, options.extendUser);
			const entity = options.entity as any;
			const whereId = (em: any, id: string) =>
				ctx.getDriverKind() === 'mongo' ? { id } : primaryKeyWhere(em, entity, id);
			const findEmail = async (email: string, populate: boolean) => {
				const em = ctx.getEm();
				const findOptions = populate ? { populate: [fields.password] } : {};
				const lowered = email.trim().toLowerCase();
				const exact = await em.findOne(entity, { [fields.email]: lowered }, findOptions);
				if (exact) return exact;
				if (ctx.getDriverKind() === 'mongo') {
					return em.findOne(
						entity,
						{ [fields.email]: new RegExp(`^${escapeRegExp(lowered)}$`, 'i') },
						findOptions,
					);
				}
				// Stored with capitals: compare lower(column) (no index; only when the exact match failed)
				const meta = em.getMetadata().find(entity);
				const column = meta?.properties?.[fields.email]?.fieldNames?.[0] ?? fields.email;
				const quote = (name: string) => em.getPlatform().quoteIdentifier(name);
				return em.findOne(
					entity,
					{ [raw((alias: string) => `lower(${quote(alias)}.${quote(column)})`)]: lowered },
					findOptions,
				);
			};
			const bound: BoundUserSource = {
				name: ctx.name,
				entity,
				foundIsSerialized: options.getSerializedUserById !== undefined,
				findById: async id => {
					if (options.getSerializedUserById) return options.getSerializedUserById(id);
					if (options.findById) return options.findById(id, serializeCtx);
					const em = ctx.getEm();
					return em.findOne(entity, whereId(em, id));
				},
				...(entity
					? {
							findForSignIn: (email: string) => findEmail(email, true),
							passwordHashOf: (user: unknown) => (user as any)?.[fields.password],
							setPasswordHash: async (user: unknown, hash: string) => {
								const em = ctx.getEm().fork();
								const id = bound.idOf(user);
								await em.nativeUpdate(entity, whereId(em, id), { [fields.password]: hash });
								(user as any)[fields.password] = hash;
							},
							setEmail: async (user: unknown, email: string) => {
								const em = ctx.getEm().fork();
								const id = bound.idOf(user);
								await em.nativeUpdate(entity, whereId(em, id), { [fields.email]: email });
								(user as any)[fields.email] = email;
							},
						}
					: {}),
				...(options.verifyPassword ? { verifyPassword: options.verifyPassword } : {}),
				canSignIn: async user => (options.canSignIn ? !!(await options.canSignIn(user)) : true),
				serialize: async user => serializer(user, serializeCtx),
				idOf: user => String((user as any)?.id ?? (user as any)?._id),
			};
			return bound;
		},
	};
}

/** A user of {@link memoryUsers}. `password` is plain text (hashed at once); or give `passwordHash`. */
export interface MemoryUser {
	id: string | number;
	email: string;
	password?: string;
	passwordHash?: string;
	[key: string]: unknown;
}

export interface MemoryUsersOptions {
	canSignIn?: (user: MemoryUser) => boolean | Promise<boolean>;
	/** The public user. Default: every field but the password, `id` as a string. */
	serializeUser?: (user: MemoryUser) => AuthUser | Promise<AuthUser>;
	/** bcrypt cost for plain-text passwords. Default 4 (the minimum: tests stay fast). */
	cost?: number;
}

/** A {@link UserSource} in memory, with methods to change its users in tests. */
export interface MemoryUserSource extends UserSource {
	/** Add (or replace) a user. */
	add(user: MemoryUser): void;
	/** Change a user's fields. */
	update(id: string | number, patch: Partial<MemoryUser>): void;
	/** Remove a user. */
	remove(id: string | number): void;
	/** A user as stored (password hashed). */
	get(id: string | number): MemoryUser | undefined;
}

/**
 * Users in memory, for tests and adapter packages that have no database. Exported from
 * `@maxal_studio/kratosjs/testing`.
 *
 * ```ts
 * const users = memoryUsers([{ id: 1, email: 'ada@example.com', password: 'secret' }]);
 * panel.auth({ secret, store: new MemoryAuthStore(), users: { default: users } });
 * ```
 */
export function memoryUsers(initial: MemoryUser[] = [], options: MemoryUsersOptions = {}): MemoryUserSource {
	const cost = options.cost ?? 4;
	const rows = new Map<string, MemoryUser>();
	const store = (user: MemoryUser) => {
		const { password, ...rest } = user;
		if (password !== undefined && Buffer.byteLength(password, 'utf8') > 72) {
			throw new Error('[kratosjs] memoryUsers: a password over 72 bytes cannot be hashed with bcrypt.');
		}
		const passwordHash = password !== undefined ? hashSync(password, cost) : user.passwordHash;
		rows.set(String(user.id), { ...rest, ...(passwordHash ? { passwordHash } : {}) });
	};
	for (const user of initial) store(user);
	const copy = (user: MemoryUser | undefined) => (user ? structuredClone(user) : null);

	const source: MemoryUserSource = {
		[USER_SOURCE]: true,
		add: store,
		update(id, patch) {
			const current = rows.get(String(id));
			if (!current) throw new Error(`[kratosjs] memoryUsers: no user ${id}.`);
			store({ ...current, ...patch, id: current.id } as MemoryUser);
		},
		remove(id) {
			rows.delete(String(id));
		},
		get: id => copy(rows.get(String(id))) ?? undefined,
		bind(ctx) {
			return {
				name: ctx.name,
				findById: async id => copy(rows.get(String(id))),
				findForSignIn: async email => {
					const wanted = email.trim().toLowerCase();
					return copy([...rows.values()].find(user => String(user.email).toLowerCase() === wanted));
				},
				// password() never rehashes them: test users keep their cheap hash
				rehash: false,
				passwordHashOf: user => (user as MemoryUser).passwordHash,
				setPasswordHash: async (user, hash) => {
					const current = rows.get(String((user as MemoryUser).id));
					if (current) current.passwordHash = hash;
				},
				setEmail: async (user, email) => {
					const current = rows.get(String((user as MemoryUser).id));
					if (current) current.email = email;
				},
				canSignIn: async user => (options.canSignIn ? !!(await options.canSignIn(user as MemoryUser)) : true),
				serialize: async user => {
					if (options.serializeUser)
						return withNormalizedRole(await options.serializeUser(user as MemoryUser));
					const { passwordHash: _hash, password: _password, ...rest } = user as MemoryUser;
					return withNormalizedRole({ ...rest, id: String(rest.id) } as AuthUser);
				},
				idOf: user => String((user as MemoryUser).id),
			};
		},
	};
	return source;
}

/** The default bcrypt check (never throws). */
export const defaultVerifyPassword = bcryptVerify;
