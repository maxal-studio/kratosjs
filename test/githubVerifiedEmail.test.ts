import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitHubAuthProvider } from '../src';

/** The GitHub provider links accounts by email, so only a verified address may be used. */
function stubGitHub(profile: Record<string, unknown>, emails: unknown[]) {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string) => {
			const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
			if (url.includes('access_token')) return json({ access_token: 'gh-token' });
			if (url.endsWith('/user/emails')) return json(emails);
			return json(profile);
		}),
	);
}

function provider() {
	const found: string[] = [];
	const github = new GitHubAuthProvider({
		clientId: 'id',
		clientSecret: 'secret',
		callbackUrl: 'http://localhost/cb',
		findUser: async profile => {
			found.push(profile.email);
			return { id: 1, email: profile.email };
		},
	} as any);
	return { github, found };
}

afterEach(() => vi.unstubAllGlobals());

describe('GitHub sign-in email', () => {
	it('uses the primary verified address, never an unverified one', async () => {
		stubGitHub({ id: 7, login: 'mallory', email: 'victim@example.com' }, [
			{ email: 'victim@example.com', primary: true, verified: false },
			{ email: 'mallory@example.com', primary: false, verified: true },
		]);
		const { github, found } = provider();
		await github.handleCallback('code', 'state');
		expect(found).toEqual(['mallory@example.com']);
	});

	it('refuses the sign-in when no address is verified', async () => {
		stubGitHub({ id: 7, login: 'mallory', email: 'victim@example.com' }, [
			{ email: 'victim@example.com', primary: true, verified: false },
		]);
		const { github, found } = provider();
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		expect(await github.handleCallback('code', 'state')).toBeNull();
		expect(found).toEqual([]);
	});
});
