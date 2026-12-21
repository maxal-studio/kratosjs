import 'reflect-metadata';
import { Controller, Get, Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter as NestFastifyPlatform, type NestFastifyApplication } from '@nestjs/platform-fastify';
import fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	KratosHttpAdapter,
	type AdapterInitContext,
	type AdminSpaService,
	type RouteDefinition,
	type StaticMount,
} from '@maxal_studio/kratosjs';
import { runHttpAdapterContractSuite } from '@maxal_studio/kratosjs/testing';
import { ExpressAdapter } from '@maxal_studio/kratosjs-express';
import { FastifyAdapter } from '@maxal_studio/kratosjs-fastify';
import { NestAdapter } from '../src/index.js';

/**
 * The NestJS integration runs the same HTTP contract suite as every adapter: the panel
 * mounted onto an app Nest owns, on both of Nest's platforms (`@nestjs/platform-express`
 * and `@nestjs/platform-fastify`), as an app's main.ts does it. Nest answers CORS, unknown
 * paths and owns the server's settings, so the suite skips those tests (`ownsServer: false`).
 */

@Controller()
class AppController {
	@Get('nest-owned')
	owned() {
		return { nest: true };
	}
}

@Module({ controllers: [AppController] })
class AppModule {}

/** The Nest application's own lifecycle around NestAdapter, as an app's main.ts runs it. */
abstract class NestHost extends KratosHttpAdapter {
	readonly name = 'nestjs';
	protected nest?: NestAdapter;

	protected abstract createNest(): Promise<NestAdapter>;
	protected abstract listenNest(port: number): Promise<void>;
	protected abstract closeNest(): Promise<void>;

	async init(ctx: AdapterInitContext): Promise<void> {
		this.nest = await this.createNest();
		await this.nest.init(ctx);
	}
	registerRoute(route: RouteDefinition): void {
		this.nest!.registerRoute(route);
	}
	useStatic(mount: StaticMount): void {
		this.nest!.useStatic(mount);
	}
	serveAdminSpa(spa: AdminSpaService): void | Promise<void> {
		return this.nest!.serveAdminSpa(spa);
	}
	async listen(port: number, callback?: () => void): Promise<void> {
		await this.nest!.listen(); // a no-op: Nest binds the port
		await this.listenNest(port);
		callback?.();
	}
	async close(): Promise<void> {
		// The panel's stop(), then the app's own shutdown
		await this.nest?.close();
		await this.closeNest();
	}
	getNative<T = unknown>(): T {
		return this.nest!.getNative<T>();
	}
	getPort(): number {
		return this.nest!.getPort();
	}
}

class NestExpressHost extends NestHost {
	app?: INestApplication;
	protected async createNest(): Promise<NestAdapter> {
		// bodyParser:false, as the integration guide says: KratosJs reads the panel's bodies
		this.app = await NestFactory.create(AppModule, { bodyParser: false, logger: false });
		return new NestAdapter(this.app, new ExpressAdapter({ app: this.app.getHttpAdapter().getInstance() }));
	}
	protected async listenNest(port: number): Promise<void> {
		await this.app!.listen(port, '127.0.0.1');
	}
	protected async closeNest(): Promise<void> {
		await this.app?.close();
	}
}

/** What NestAdapter reads from a Nest application (the close() tests' bare fastify instance). */
function standInNestApp(instance: FastifyInstance): INestApplication {
	return {
		getHttpAdapter: () => ({ getInstance: () => instance, getType: () => 'fastify' }),
		getHttpServer: () => instance.server,
	} as unknown as INestApplication;
}

class NestFastifyHost extends NestHost {
	app?: NestFastifyApplication;
	protected async createNest(): Promise<NestAdapter> {
		// Nest's defaults (its own body parsers on): KratosJs reads the panel's bodies itself
		this.app = await NestFactory.create<NestFastifyApplication>(AppModule, new NestFastifyPlatform(), {
			logger: false,
		});
		return new NestAdapter(this.app, new FastifyAdapter({ app: this.app.getHttpAdapter().getInstance() }));
	}
	protected async listenNest(port: number): Promise<void> {
		await this.app!.listen(port, '127.0.0.1');
	}
	protected async closeNest(): Promise<void> {
		await this.app?.close();
	}
}

runHttpAdapterContractSuite({
	name: 'NestAdapter (Nest on Express)',
	createAdapter: () => new NestExpressHost(),
	test: { describe, it, expect, beforeAll, afterAll },
	ownsServer: false,
});

runHttpAdapterContractSuite({
	name: 'NestAdapter (Nest on Fastify)',
	createAdapter: () => new NestFastifyHost(),
	test: { describe, it, expect, beforeAll, afterAll },
	ownsServer: false,
});

describe('NestAdapter.close()', () => {
	const stub = () =>
		({
			getRequestIdHeader: () => 'x-request-id',
			getBasePath: () => '/kratosjs/api',
			getPanelPath: () => '/',
			getTrustProxyFn: () => undefined,
			errorResponse: () => ({ status: 500, headers: {}, body: {} }),
		}) as never;

	for (const [platform, Host] of [
		['Express', NestExpressHost],
		['Fastify', NestFastifyHost],
	] as const) {
		it(`leaves the server Nest owns running (Nest on ${platform})`, async () => {
			const host = new Host();
			await host.init({ panel: stub(), basePath: '/kratosjs/api', panelPath: '/', bodyLimit: '1mb' });
			await host.listen(0);
			const port = host.getPort();
			try {
				// What panel.stop() runs: the panel lets go of what it owns, not of Nest's server
				await (host as unknown as { nest: NestAdapter }).nest.close();
				const res = await fetch(`http://127.0.0.1:${port}/nest-owned`);
				expect(res.status).toBe(200);
				expect(await res.json()).toEqual({ nest: true });
			} finally {
				await host.close();
			}
		});
	}

	it('closes the admin client dev server it started', async () => {
		let closed = 0;
		const app = standInNestApp(fastify());
		const nest = new NestAdapter(app, new FastifyAdapter({ app: app.getHttpAdapter().getInstance() }));
		// serveAdminSpa hands the SPA service to the inner adapter; close() must still close it
		const spa = { mode: 'development', close: async () => void closed++ } as unknown as AdminSpaService;
		(nest as unknown as { inner: KratosHttpAdapter }).inner.serveAdminSpa = async () => undefined;
		await nest.serveAdminSpa(spa);
		await nest.close();
		expect(closed).toBe(1);
	});
});
