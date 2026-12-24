import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { $$grokAuth, login } from './grok-auth.ts';
import { alive, computer, failure, say, script } from './grok-fixture.ts';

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

async function statusOf(content: unknown) {

    const loginHome = await home();

    try {

        await writeFile(join(loginHome, '.grok', 'auth.json'), JSON.stringify(content), { mode: 0o600 });

        return (await $$grokAuth.status({ loginHome })).signedIn;
    } finally {

        await rm(loginHome, { recursive: true, force: true });
    }
}

test.each([
    ['the public CLI, as on a server', { 'https://auth.x.ai::b1a00492-073a-47ea-816f-4c329264a828': { refresh_token: 'token', key: 'session-key', auth_mode: 'oidc' } }],
    ['the service of a company', { 'https://acme.example.com/oauth::grok': { key: 'session-key', auth_mode: 'oidc' } }],
    ['the CLI that shares its sign-in with Cursor', { 'cursor::session': { refresh_token: 'token', key: 'session-key' } }],
    ['an older CLI', { cursorAuth: { session: { refresh_token: 'token', key: '' } } }],
    ['one of several entries', { 'xai::api_key': { key: 'api-key' }, 'https://auth.x.ai::id': { key: 'session-key' } }],
])('status finds the sign-in of %s', async (_name, content) => {

    expect(await statusOf(content)).toBe(true);
});

test.each([
    ['nothing', {}],
    ['no object', 'text'],
    ['a sign-in without a token', { 'https://auth.x.ai::id': { key: '', refresh_token: '' } }],
    ['only an API key', { 'xai::api_key': { key: 'api-key' }, 'cursor::api_key': { key: 'api-key' }, 'cursor::xai_api_key': { key: 'api-key' } }],
    // The CLI itself no longer accepts this one.
    ['only the sign-in of a time before the current service', { 'https://accounts.x.ai/sign-in': { key: 'old', auth_mode: 'web_login' } }],
])('status is signed out when the file has %s', async (_name, content) => {

    expect(await statusOf(content)).toBe(false);
});

// What `grok login --device-code` writes, all of it to stderr.
const link = (url: string) =>
    say(`\nTo sign in, open this URL in a browser:\n\n  \x1b[4m${url}\x1b[0m\n\nand confirm this code:\n\n  ABCD-EFGH\n\nWaiting for the sign-in to finish...`, 'err');

const URL_SHOWN = 'https://accounts.x.ai/oauth2/device?user_code=ABCD-EFGH';

const WAIT = 'exec sleep 60\n';

const STORE = `echo '{"https://auth.x.ai::id":{"key":"session-key"}}' > "$HOME/.grok/auth.json"\n`;

async function installed(login: string) {

    const machine = await computer();

    return Object.assign(machine, { options: { executable: await machine.install('grok', script({ login })), loginHome: machine.root } });
}

test('login shows the link and ends when the user has signed in', async () => {

    await using machine = await installed(
        `[ "$*" = 'login --device-code' ] || exit 9\necho $$ > "$HOME/pid"\n` + link(URL_SHOWN) + 'while [ ! -e "$HOME/confirmed" ]; do sleep 0.05; done\n' + STORE,
    );

    const session = await login(machine.options);

    expect(session.url).toBe(URL_SHOWN);
    expect((await stat(join(machine.root, '.grok'))).mode & 0o777).toBe(0o700);
    await writeFile(join(machine.root, 'confirmed'), '');
    expect(await session.done).toBeUndefined();
});

test('a sign-in that leaves nothing behind says so instead of passing for a good one', async () => {

    await using machine = await installed(link(URL_SHOWN) + 'sleep 0.2\n');

    const error = await failure((await login(machine.options)).done);

    expect(error.code).toBe('sign_in_failed');
    expect(error.message).toContain('could not find');
});

test('login opens only links of known hosts', async () => {

    const trusted = 'https://cursor.com/loginDeepControl?challenge=1';

    const strange = [
        'http://cursor.com/x',
        'https://cursor.com.evil.io/x',
        'https://evilcursor.com/x',
        'https://cursor.com@evil.io/x',
        'https://user:pw@cursor.com/x',
        'https://cursor.com:8443/x',
    ];

    await using machine = await installed(strange.map(link).join('') + link(trusted) + WAIT);

    const session = await login(machine.options);

    expect(session.url).toBe(trusted);
    session.cancel();
    await expect(session.done).rejects.toThrow('cancelled');
});

test('a second login joins the one that waits, and another home gets its own', async () => {

    await using machine = await installed(link(URL_SHOWN) + WAIT);

    const [first, second, other] = await Promise.all([login(machine.options), login(machine.options), login({ ...machine.options, loginHome: join(machine.root, 'other') })]);

    expect(second).toBe(first);
    expect(other).not.toBe(first);

    first.cancel();
    await expect(first.done).rejects.toThrow(expect.objectContaining({ name: 'AbortError' }));

    // The other sign-in is still waiting, and a new one can start here.
    const again = await login(machine.options);

    expect(again).not.toBe(first);
    expect(await Promise.race([other.done, Bun.sleep(100).then(() => 'waiting')])).toBe('waiting');

    for (const session of [again, other]) {

        session.cancel();
        await session.done.catch(() => {});
    }
});

test('cancel ends the CLI and everything it started', async () => {

    await using machine = await installed('sleep 60 &\necho "$! $$" > "$HOME/pids"\n' + link(URL_SHOWN) + 'wait\n');

    const session = await login(machine.options);

    const pids = (await readFile(join(machine.root, 'pids'), 'utf8')).trim().split(' ').map(Number);

    expect(pids.map(alive)).toEqual([true, true]);
    session.cancel();
    await session.done.catch(() => {});
    await Bun.sleep(50);
    expect(pids.map(alive)).toEqual([false, false]);
});

test('a sign-in that nobody finishes times out', async () => {

    await using machine = await installed(link(URL_SHOWN) + WAIT);

    const session = await login({ ...machine.options, timeoutMs: 1500 });

    expect((await failure(session.done)).code).toBe('timed_out');
});

test.each([
    ['refuses the user', link(URL_SHOWN) + "sleep 0.2\necho 'Error: access denied' >&2\nexit 1\n", 'sign_in_failed', 'did not finish'],
    ['loses the connection', link(URL_SHOWN) + "sleep 0.2\necho 'error sending request: dns error' >&2\nexit 1\n", 'sign_in_failed', 'internet connection'],
] as const)('login fails when the service %s', async (_name, content, code, words) => {

    await using machine = await installed(content);

    const error = await failure((await login(machine.options)).done);

    expect(error.code).toBe(code);
    expect(error.message).toContain(words);
});

test.each([
    ['does not know the option', 'echo "error: unexpected argument \'--device-code\' found" >&2\nexit 2\n', 'cli_outdated'],
    ['ends without a link', 'exit 0\n', 'sign_in_failed'],
    ['shows no link', WAIT, 'sign_in_failed'],
    ['is offline', "echo 'connect ECONNREFUSED 1.2.3.4:443' >&2\nexit 1\n", 'sign_in_failed'],
] as const)('login does not start when the CLI %s, and can be tried again', async (_name, content, code) => {

    await using machine = await installed(content);

    expect((await failure(login({ ...machine.options, linkMs: 1500 }))).code).toBe(code);

    await machine.install('grok', script({ login: link(URL_SHOWN) + WAIT }));

    const session = await login(machine.options);

    expect(session.url).toBe(URL_SHOWN);
    session.cancel();
    await session.done.catch(() => {});
});

test('login explains a CLI that is not there and a home it cannot use', async () => {

    await using machine = await installed('exit 0\n');

    const { executable, loginHome } = machine.options;

    expect((await failure(login({ executable: join(machine.root, 'nothing'), loginHome }))).code).toBe('cli_missing');
    expect((await failure(login({ executable: 'grok', loginHome }))).code).toBe('cli_missing');
    expect((await failure(login({ executable, loginHome: 'home' }))).code).toBe('cli_broken');
    // A file where the folder should be.
    expect((await failure(login({ executable, loginHome: executable }))).code).toBe('cli_broken');
});
