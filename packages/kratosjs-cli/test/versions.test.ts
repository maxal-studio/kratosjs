import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';

// The CLI is released in lockstep with the framework (scripts/version.mjs), so a CLI x.y.z
// must scaffold apps on ^x.y.z, whatever project it is installed in. It used to read the
// version of the project four folders above its own files (an app or plugin that had the
// CLI as a dependency gave ^1.0.0) and otherwise the latest published version.

const cliPkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
let tmp: string;

afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('scaffolded dependency ranges', () => {
	it('follow the CLI version when the CLI is installed in another project', async () => {
		tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-cli-host-'));
		fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'host', version: '1.0.0' }));
		const cliDir = path.join(tmp, 'node_modules', '@maxal_studio', 'kratosjs-cli');
		fs.mkdirSync(path.join(cliDir, 'src'), { recursive: true });
		fs.writeFileSync(path.join(cliDir, 'package.json'), JSON.stringify({ ...cliPkg, version: '9.8.7' }));
		fs.copyFileSync(path.join(__dirname, '..', 'src', 'versions.ts'), path.join(cliDir, 'src', 'versions.ts'));

		const versions = await import(path.join(cliDir, 'src', 'versions.ts'));
		for (const dep of [
			'kratosCoreDep',
			'kratosReactDep',
			'kratosExpressDep',
			'kratosFastifyDep',
			'kratosHapiDep',
			'kratosKoaDep',
		]) {
			expect([dep, versions[dep](false)]).toEqual([dep, '^9.8.7']);
		}
	}, 60_000);
});
