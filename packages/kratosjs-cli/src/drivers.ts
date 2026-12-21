export type DriverKey = 'mysql' | 'postgresql' | 'mariadb' | 'sqlite' | 'mongo';

export interface DriverDescriptor {
	key: DriverKey;
	label: string;
	/** 'sql' | 'mongo' — drives the entity PK shape, migrations and the ORM setup */
	kind: 'sql' | 'mongo';
	/** The driver package, e.g. '@mikro-orm/mysql' */
	packageName: string;
	/** npm dependencies (name -> semver) added to the generated app */
	dependencies: Record<string, string>;
	/** The connection options (driver excluded), one per line, without indentation */
	connection: string[];
	/** Contents of .env.example (the shared PORT and AUTH_SECRET are added around it) */
	envVars: string;
}

/**
 * The lowest MikroORM release KratosJs 4.0 supports. Every @mikro-orm/* package of an app
 * must be on the same version, so they all share this range.
 */
export const MIKRO_ORM_VERSION = '^7.2.14';

const MIGRATIONS = { '@mikro-orm/migrations': MIKRO_ORM_VERSION };

function sqlServer(port: string, user: string): string[] {
	return [
		"host: process.env.DATABASE_HOST || 'localhost',",
		`port: parseInt(process.env.DATABASE_PORT || '${port}', 10),`,
		`user: process.env.DATABASE_USER || '${user}',`,
		"password: process.env.DATABASE_PASSWORD || '',",
		"dbName: process.env.DATABASE_NAME || 'kratosjs',",
	];
}

function sqlServerEnv(port: string, user: string): string {
	return `DATABASE_HOST="localhost"
DATABASE_PORT="${port}"
DATABASE_USER="${user}"
DATABASE_PASSWORD=""
DATABASE_NAME="kratosjs"`;
}

export const DRIVERS: Record<DriverKey, DriverDescriptor> = {
	mysql: {
		key: 'mysql',
		label: 'MySQL',
		kind: 'sql',
		packageName: '@mikro-orm/mysql',
		dependencies: { '@mikro-orm/mysql': MIKRO_ORM_VERSION, ...MIGRATIONS },
		connection: sqlServer('3306', 'root'),
		envVars: sqlServerEnv('3306', 'root'),
	},
	postgresql: {
		key: 'postgresql',
		label: 'PostgreSQL',
		kind: 'sql',
		packageName: '@mikro-orm/postgresql',
		dependencies: { '@mikro-orm/postgresql': MIKRO_ORM_VERSION, ...MIGRATIONS },
		connection: sqlServer('5432', 'postgres'),
		envVars: sqlServerEnv('5432', 'postgres'),
	},
	mariadb: {
		key: 'mariadb',
		label: 'MariaDB',
		kind: 'sql',
		packageName: '@mikro-orm/mariadb',
		dependencies: { '@mikro-orm/mariadb': MIKRO_ORM_VERSION, ...MIGRATIONS },
		connection: sqlServer('3306', 'root'),
		envVars: sqlServerEnv('3306', 'root'),
	},
	sqlite: {
		key: 'sqlite',
		label: 'SQLite',
		kind: 'sql',
		packageName: '@mikro-orm/sqlite',
		dependencies: { '@mikro-orm/sqlite': MIKRO_ORM_VERSION, ...MIGRATIONS },
		connection: ["dbName: process.env.DATABASE_NAME || 'kratosjs.sqlite',"],
		envVars: `DATABASE_NAME="kratosjs.sqlite"`,
	},
	mongo: {
		key: 'mongo',
		label: 'MongoDB',
		kind: 'mongo',
		packageName: '@mikro-orm/mongodb',
		dependencies: {
			'@mikro-orm/mongodb': MIKRO_ORM_VERSION,
			// Plugins may ship MongoDB migrations
			'@mikro-orm/migrations-mongodb': MIKRO_ORM_VERSION,
		},
		connection: [
			"clientUrl: process.env.DATABASE_URL || 'mongodb://localhost:27017',",
			"dbName: process.env.DATABASE_NAME || 'kratosjs',",
		],
		envVars: `DATABASE_URL="mongodb://localhost:27017"
DATABASE_NAME="kratosjs"`,
	},
};

export const DRIVER_KEYS = Object.keys(DRIVERS) as DriverKey[];

/** The driver of an existing app, from its package.json dependencies. */
export function detectDriver(dependencies: Record<string, string>): DriverDescriptor | null {
	return DRIVER_KEYS.map(key => DRIVERS[key]).find(driver => driver.packageName in dependencies) ?? null;
}
