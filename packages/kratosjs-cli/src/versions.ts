import fs from 'fs';
import path from 'path';

/**
 * Dependency ranges for the @maxal_studio packages a scaffolded app or plugin needs.
 *
 * Every @maxal_studio package is released in lockstep (scripts/version.mjs), and the
 * templates this CLI writes match the framework of the same version. So a CLI x.y.z
 * scaffolds `^x.y.z`. Never read the version from the surrounding folders: installed as
 * a dependency, those belong to whatever project installed the CLI.
 */
function cliVersion(): string | null {
	// src/versions.ts and dist/versions.js both sit one folder below package.json
	const pkgPath = path.join(__dirname, '..', 'package.json');
	try {
		const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { version?: string };
		return typeof pkg.version === 'string' ? pkg.version : null;
	} catch {
		return null;
	}
}

function range(local: boolean, localPath: string): string {
	if (local) {
		return localPath;
	}
	const version = cliVersion();
	return version ? `^${version}` : 'latest';
}

/** Semver range for @maxal_studio/kratosjs. */
export function kratosCoreDep(local: boolean): string {
	return range(local, 'file:..');
}

/** Semver range for @maxal_studio/kratosjs-react. */
export function kratosReactDep(local: boolean): string {
	return range(local, 'file:../packages/kratosjs-react');
}

/** Semver range for @maxal_studio/kratosjs-express (the default HTTP adapter). */
export function kratosExpressDep(local: boolean): string {
	return range(local, 'file:../packages/kratosjs-express');
}

/** Semver range for @maxal_studio/kratosjs-fastify (an alternative HTTP adapter). */
export function kratosFastifyDep(local: boolean): string {
	return range(local, 'file:../packages/kratosjs-fastify');
}

/** Semver range for @maxal_studio/kratosjs-hapi (an alternative HTTP adapter). */
export function kratosHapiDep(local: boolean): string {
	return range(local, 'file:../packages/kratosjs-hapi');
}

/** Semver range for @maxal_studio/kratosjs-koa (an alternative HTTP adapter). */
export function kratosKoaDep(local: boolean): string {
	return range(local, 'file:../packages/kratosjs-koa');
}
