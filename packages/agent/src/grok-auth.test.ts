import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { $$grokAuth } from './grok-auth.ts';

async function home() {

    const root = await mkdtemp(join(tmpdir(), 'grok-auth-'));

    await mkdir(join(root, '.grok'), { recursive: true });

    return root;
}

test('status is signed out without auth.json', async () => {

    const loginHome = await home();

    try {

        expect(await $$grokAuth.status({ loginHome })).toEqual({ signedIn: false });
    } finally {

        await rm(loginHome, { recursive: true, force: true });
    }
});

test('status is signed in when a refresh token is present', async () => {

    const loginHome = await home();

    await writeFile(join(loginHome, '.grok', 'auth.json'), JSON.stringify({ 'cursor::session': { refresh_token: 'token', key: 'session-key' } }), { mode: 0o600 });

    try {

        expect(await $$grokAuth.status({ loginHome })).toEqual({ signedIn: true });
    } finally {

        await rm(loginHome, { recursive: true, force: true });
    }
});

test('status accepts the legacy cursorAuth.session shape', async () => {

    const loginHome = await home();

    await writeFile(join(loginHome, '.grok', 'auth.json'), JSON.stringify({ cursorAuth: { session: { refresh_token: 'token', key: '' } } }), { mode: 0o600 });

    try {

        expect(await $$grokAuth.status({ loginHome })).toEqual({ signedIn: true });
    } finally {

        await rm(loginHome, { recursive: true, force: true });
    }
});

test('login returns the sign-in URL from CLI output', async () => {

    const loginHome = await home();

    const executable = join(loginHome, 'fake-grok');

    await writeFile(
        executable,
        `#!/usr/bin/env python3
import sys, time
assert sys.argv[1:3] == ['login', '--oauth']
print('Open this URL in a browser to sign in:', flush=True)
print(flush=True)
print('  https://cursor.com/api/auth/login?example=1', flush=True)
print(flush=True)
print('Waiting for the sign-in to finish...', flush=True)
time.sleep(30)
`,
        { mode: 0o700 },
    );

    try {

        const session = await $$grokAuth.login({ executable, loginHome });

        expect(session.url).toBe('https://cursor.com/api/auth/login?example=1');
        session.cancel();
        expect(await session.done).toBe(false);
    } finally {

        await rm(loginHome, { recursive: true, force: true });
    }
});
