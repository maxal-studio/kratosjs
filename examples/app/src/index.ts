import 'dotenv/config';
import path from 'path';
import { Panel, LocalMediaAdapter, entityUsers, oauth, password } from '@maxal_studio/kratosjs';
import { ExpressAdapter } from '@maxal_studio/kratosjs-express';
import { MongoDriver } from '@mikro-orm/mongodb';
import { Migrator } from '@mikro-orm/migrations-mongodb';
import { UserResource } from './resources/UserResource';
import { ShowcaseResource } from './resources/ShowcaseResource';
import { PostResource } from './resources/PostResource';
import { CommentResource } from './resources/CommentResource';
import { User } from './entities/User';
import { seedAdminUser } from './seedAdminUser';
import { seedSampleContent } from './seedSampleContent';
import { Migration20250100000000EnsureUserCollection } from './migrations/Migration20250100000000EnsureUserCollection';

const PORT = 3001;
const uploadsPath = path.join(process.cwd(), 'uploads');
const assetsPath = path.join(process.cwd(), 'assets');

const DATABASE_HOST = process.env.DATABASE_HOST || 'localhost';
const DATABASE_PORT = process.env.DATABASE_PORT || '27017';
const DATABASE_NAME = process.env.DATABASE_NAME || 'kratosjs';

const adminPanel = Panel.make('admin')
	.title('KratosJs (MongoDB)')
	.favicon('/assets/icon.png')
	// The HTTP framework is pluggable — Express is the default adapter.
	.httpAdapter(new ExpressAdapter())
	// Admin UI at '/admin', leaving '/' free for the server-rendered front end below.
	// Views (SSR) are enabled by default — no .views() call needed.
	.panelPath('/admin')
	.orm(
		{
			driver: MongoDriver,
			clientUrl: `mongodb://${DATABASE_HOST}:${DATABASE_PORT}`,
			dbName: DATABASE_NAME,
			extensions: [Migrator],
		},
		{ migrate: true, updateSchema: true },
	)
	.mediaAdapters([
		new LocalMediaAdapter({
			name: 'local-uploads',
			uploadPath: uploadsPath,
			publicUrl: `http://localhost:${PORT}/uploads`,
			createDirectories: true,
			isDefault: true,
		}),
	])
	.resources([UserResource, ShowcaseResource, PostResource, CommentResource])
	.registerMigrations([Migration20250100000000EnsureUserCollection]);

adminPanel.auth({
	// The app secret (AUTH_SECRET, at least 32 random characters): sessions, CSRF tokens and
	// signed media URLs are keyed from it. 'change-me' is a placeholder: it only warns in
	// development, and production refuses to start with it.
	secret: process.env.AUTH_SECRET || 'change-me',
	// Email + password sign-in (the default method) into a session cookie; sessions live in
	// this app's database (KratosJs adds its kratos_* tables to the ORM it builds).
	users: {
		default: entityUsers({
			entity: User,
			// To expose extra columns to the client (and req.authUser), add them once here:
			// extendUser: (user) => ({ department: user.department }),
		}),
	},
	// GitHub sign-in, off unless GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET are set. Register the
	// callback http://localhost:3001/kratosjs/api/auth/oauth/github/callback with your GitHub
	// OAuth app. A GitHub account signs in only once linked to a user (from the user's own
	// session: POST /auth/identities/github/link); onNewIdentity could create users instead.
	methods: [
		password(),
		...(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET
			? [oauth.github({ clientId: process.env.GITHUB_CLIENT_ID, clientSecret: process.env.GITHUB_CLIENT_SECRET })]
			: []),
	],
});

adminPanel.useStatic('/assets', assetsPath);

// Server-rendered front page at '/'. `reply.view(component, props)` renders the React
// page in src/views/pages/Home.tsx (SSR on first visit, JSON on client navigation).
adminPanel.route('get', '/', (_req, reply) =>
	reply.view('Home', {
		title: 'KratosJs (MongoDB)',
		adminUrl: adminPanel.getPanelPath(),
		renderedAt: new Date().toISOString(),
	}),
);

adminPanel
	.start(PORT, async () => {
		await seedAdminUser(adminPanel);
		await seedSampleContent(adminPanel);
		console.log(`🚀 KratosJs API Server running on http://localhost:${PORT}`);
		console.log(`🏠 Landing page: http://localhost:${PORT}/`);
		console.log(`📊 Admin Panel: http://localhost:${PORT}${adminPanel.getPanelPath()}`);
		if (process.env.NODE_ENV !== 'production') console.log('🔐 Login: admin@example.com / password');
	})
	.catch((error: any) => {
		console.error('Failed to start panel:', error);
		process.exit(1);
	});
