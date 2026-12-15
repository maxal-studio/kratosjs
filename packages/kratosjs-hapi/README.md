# @maxal_studio/kratosjs-hapi

Hapi HTTP adapter for [KratosJs](https://github.com/maxal-studio/kratosjs) admin panels.

KratosJs core is HTTP-framework agnostic — an adapter package wires it to a concrete
framework. Scaffold a Hapi app directly with `kratosjs new my-app --http hapi`.

## Install

```bash
npm install @maxal_studio/kratosjs-hapi
```

## Usage

```typescript
import { Panel } from '@maxal_studio/kratosjs';
import { HapiAdapter } from '@maxal_studio/kratosjs-hapi';

const panel = Panel.make('admin').httpAdapter(new HapiAdapter());
// ... resources, auth, orm ...

await panel.start(3000);
```

### Custom routes stay framework-neutral

The same handler code runs on the express, fastify, and hapi adapters:

```typescript
panel.registerRoute('get', '/greet', (req, reply) => {
	reply.json({ hello: (req.query.name as string) || 'there' });
});
```

### Body limit

Since 4.0 this adapter honours `panel.http({ bodyLimit, uploadBodyLimit })` (defaults '1mb'
and '50mb') and per-route limits, using Hapi's per-route `payload.maxBytes`:

```typescript
panel.http({ bodyLimit: '2mb' });
panel.route('post', '/imports', adminRoute(panel), { bodyLimit: '20mb' }, handler);
```

`new HapiAdapter({ bodyLimit })` still works but is deprecated.

### Escape hatch: the raw Hapi server

```typescript
import { getHapiApp } from '@maxal_studio/kratosjs-hapi';

const server = getHapiApp(panel); // or panel.getServer<Server>()
server.route({ method: 'GET', path: '/raw', handler: () => ({ raw: 'hapi' }) });
```

Register raw routes **before** `panel.start()` — Hapi forbids adding routes after the
server starts, and the admin SPA fallback is wired last.

### Mount onto an existing Hapi server

```typescript
import Hapi from '@hapi/hapi';

const server = Hapi.server();
panel.httpAdapter(new HapiAdapter({ app: server }));
```

CORS is then the host server's responsibility; the panel's routes still get their own payload limits.
