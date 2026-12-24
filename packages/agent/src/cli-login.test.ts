import { spawnSync } from 'node:child_process';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { expect, spyOn, test } from 'bun:test';

import { alive, claudeSignIn, codexSignIn, computer, failure, say } from './cli-fixture.ts';
import { $$claudeCode, $$codex, type CliTool } from './index.ts';

// The sign-in of Claude Code and Codex through the app. The scripts write what version 2.1.337 and version 0.180.0
// write. What both share with Grok Build is tested in grok-auth.test.ts.

type Tool = {
    tool: CliTool;
    args: string;
    file: string;
    url: string;
    /** What the page of the tool must show before `login` is done. */
    page: string;
    signedIn: object;
};

const CLAUDE_URL = 'https://claude.ai/oauth/authorize?code=true&client_id=abc&state=xyz';

const ASK = "printf 'Paste code here if prompted > '\n";

const CODEX_URL = 'https://auth.openai.com/codex/device';

const CODE = 'ABCD-EFGH1';

const BLUE = '\x1b[94m';

const RESET = '\x1b[0m';

const CLAUDE: Tool = {
    tool: $$claudeCode,
    args: 'auth login --claudeai',
    file: '.claude/.credentials.json',
    url: CLAUDE_URL,
    page: say(`Opening browser to sign in…\nIf the browser didn't open, visit:\n${CLAUDE_URL}`) + ASK,
    signedIn: claudeSignIn('max'),
};

const codexLink = (url: string) => say(`\n1. Open this link in your browser and sign in to your account\n   ${BLUE}${url}${RESET}`);

const codexCode = (code: string) =>
    say(`\n2. Enter this one-time code \x1b[90m(expires in 15 minutes)${RESET}\n   ${BLUE}${code}${RESET}\n\nContinue only if you started this login in Codex.`);

const CODEX: Tool = {
    tool: $$codex,
    args: 'login --device-auth',
    file: '.codex/auth.json',
    url: CODEX_URL,
    page: codexLink(CODEX_URL) + codexCode(CODE),
    signedIn: codexSignIn('plus'),
};

const BOTH = [
    ['Claude Code', CLAUDE],
    ['Codex', CODEX],
] as const;

const WAIT = 'exec sleep 60\n';

/** Shell code that waits until the test has made a file. */
const until = (name: string) => `while [ ! -e "$HOME/${name}" ]; do sleep 0.02; done\n`;

const store = ({ file, signedIn }: Tool) => `echo '${JSON.stringify(signedIn)}' > "$HOME/${file}"\n`;

/** A computer with a tool that runs the given shell code when somebody signs in. */
async function installed({ tool, args }: Tool, login: string) {

    const machine = await computer();

    const executable = await machine.install('tool', `#!/bin/sh\n[ "$*" = '${args}' ] || exit 9\necho $$ > "$HOME/pid"\n${login}`);

    const setup = { executable, loginHome: machine.root, hosted: true };

    return Object.assign(machine, {
        setup,
        login: () => tool.login!(setup),
        isStored: () => tool.isStored!(setup),
        touch: (name: string) => writeFile(join(machine.root, name), ''),
        read: async (name: string) => await readFile(join(machine.root, name), 'utf8'),
    });
}

test.each(BOTH)('%s shows its page and ends when the user has signed in', async (_name, tool) => {

    await using machine = await installed(tool, tool.page + until('confirmed') + store(tool));

    expect(await machine.isStored()).toBe(false);

    const session = await machine.login();

    expect(session.url).toBe(tool.url);
    expect(session.code).toBe(tool === CODEX ? CODE : undefined);
    // Only a page that ends with a code needs somebody to hand it over.
    expect(Boolean(session.submit)).toBe(tool === CLAUDE);
    expect(await machine.login()).toBe(session);

    await machine.touch('confirmed');
    expect(await session.done).toBeUndefined();
    expect(await machine.isStored()).toBe(true);
});

/** Everything that arrived until the test made the file `sent`. */
const TYPED = until('sent') + 'dd bs=4096 count=1 of="$HOME/typed" 2> /dev/null\n';

test.each([
    ['as it is, and only the first one', ['first#state', 'second#state'], 'first#state\n'],
    ['as one line, whatever is in it', ['one\r\ntwo\n\x00\x1b[31m\u2028\u0085 three\n', 'more'], 'onetwo[31mthree\n'],
    ['only when there is something in it', ['\r\n', 'first#state'], 'first#state\n'],
])('Claude Code gets the code %s', async (_name, codes, typed) => {

    await using machine = await installed(CLAUDE, CLAUDE.page + TYPED + store(CLAUDE));

    const session = await machine.login();

    for (const code of codes) session.submit!(code);
    await Bun.sleep(100);
    await machine.touch('sent');
    await session.done;
    expect(await machine.read('typed')).toBe(typed);
    // It is gone by now, which must not end the server.
    session.submit!('late');
});

test('a wrong code says so, without the code and the link', async () => {

    const refused = "Couldn't log in: That code wasn't accepted. It may be incomplete, expired, already used, or from an earlier sign-in attempt. Sign in again to get a new code.";

    await using machine = await installed(CLAUDE, CLAUDE.page + 'IFS= read -r code\necho "$code" >&2\n' + say(refused, 'err') + 'exit 1\n');

    const session = await machine.login();

    session.submit!('secret-code#secret-state');

    const error = await failure(session.done);

    expect(error).toEqual({ code: 'sign_in_failed', message: expect.stringContaining('did not accept this code') });
    expect($$claudeCode.problem(error.code!, { ...machine.setup, message: error.message })).toMatchObject({ title: 'The code did not work', detail: error.message });
    expect(JSON.stringify(error)).not.toMatch(/secret|https|%/);

    // Nothing of it is in the way of the next one.
    expect(await machine.login()).not.toBe(session);
    (await machine.login()).cancel();
});

const STRANGE = [
    'https://claude.ai.evil.io/x',
    'https://evilclaude.ai/x',
    'https://auth.openai.com.evil.io/x',
    'https://evil-auth.openai.com/x',
    'https://openai.com/x',
    'https://chatgpt.com/x',
    'https://cursor.com/x',
    ...['claude.ai', 'auth.openai.com'].flatMap((host) => [
        `http://${host}/x`,
        `https://${host}@evil.io/x`,
        `https://user:pw@${host}/x`,
        `https://user@${host}/x`,
        `https://${host}:8443/x`,
        `ftp://${host}/x`,
        `javascript://${host}/x`,
    ]),
];

test.each(BOTH)('%s passes on only links of its own service', async (_name, tool) => {

    await using machine = await installed(tool, STRANGE.map((url) => say(url) + say(url, 'err')).join('') + say('AAAA-BBBB') + tool.page + WAIT);

    const session = await machine.login();

    expect(session.url).toBe(tool.url);
    // A code before the link belongs to something else.
    expect(session.code).toBe(tool === CODEX ? CODE : undefined);
    session.cancel();
    await expect(session.done).rejects.toThrow('cancelled');
});

test('the pages of Claude can also be on its other hosts', async () => {

    for (const url of [
        'https://claude.com/cai/oauth/authorize?state=1',
        'https://platform.claude.com/oauth/authorize?state=1',
        'https://console.anthropic.com/oauth/authorize?state=1',
    ]) {

        await using machine = await installed(CLAUDE, say(url) + ASK + WAIT);

        const session = await machine.login();

        expect(session.url).toBe(url);
        session.cancel();
        await session.done.catch(() => {});
    }
});

/** Shell code that writes a text in two pieces, which arrive one after the other. */
const inPieces = (before: string, after: string) => `printf '%s' '${before}'\nsleep 0.1\nprintf '%s\\n' '${after}'\n`;

test('Codex waits for the code, and reads both from pieces with colors around them', async () => {

    const wrong = ['abcd-efgh1', 'ABCD-EFGH1 IJKL', 'ABC', 'ABCD-EFGH-IJKL', 'ABCD_EFGH', 'A'.repeat(13), '<b>ABCD</b>'];

    await using machine = await installed(
        CODEX,
        inPieces(`   ${BLUE}https://auth.openai.com/cod`, `ex/device${RESET}`) +
            'touch "$HOME/shown"\n' +
            until('go') +
            wrong.map((code) => codexCode(code)).join('') +
            inPieces(`   ${BLUE}ABCD-`, `EFGH1${RESET}`) +
            WAIT,
    );

    const login = machine.login();

    while (!(await Bun.file(join(machine.root, 'shown')).exists())) await Bun.sleep(20);

    // A user with the page and no code could do nothing there.
    expect(await Promise.race([login, Bun.sleep(150).then(() => 'waiting')])).toBe('waiting');
    await machine.touch('go');

    const session = await login;

    expect(session).toMatchObject({ url: CODEX_URL, code: CODE });
    session.cancel();
    await session.done.catch(() => {});
});

test('Claude Code can show its link in pieces', async () => {

    await using machine = await installed(CLAUDE, inPieces(CLAUDE_URL.slice(0, 30), CLAUDE_URL.slice(30)) + ASK + WAIT);

    const session = await machine.login();

    expect(session.url).toBe(CLAUDE_URL);
    session.cancel();
    await session.done.catch(() => {});
});

test.each(BOTH)('cancel ends %s, and a new sign-in can start at once', async (_name, tool) => {

    await using machine = await installed(tool, tool.page + (tool === CLAUDE ? 'read -r code\n' : WAIT));

    const session = await machine.login();

    const pid = Number(await machine.read('pid'));

    expect(alive(pid)).toBe(true);
    session.cancel();

    const next = await machine.login();

    expect(next).not.toBe(session);
    await expect(session.done).rejects.toThrow(expect.objectContaining({ name: 'AbortError' }));
    await Bun.sleep(50);
    expect(alive(pid)).toBe(false);
    next.cancel();
    await next.done.catch(() => {});
});

/** Holds back the timers of one length, so that a test decides when that time is over. */
function holdTimers(length: number) {

    const wait = globalThis.setTimeout;

    const held: (() => void)[] = [];

    const spy = spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number) => {

        if (ms !== length) return wait(run, ms);
        held.push(run);
    }) as typeof setTimeout);

    return { held, [Symbol.dispose]: () => spy.mockRestore() };
}

test.each([
    [CLAUDE, 5, 'its link no longer works'],
    // The page of OpenAI does not take a code when the account may not use one, and Codex does not hear of it.
    [CODEX, 10, 'switch on device code login in the security settings of ChatGPT'],
] as const)('a sign-in that nobody finishes ends by itself (%#)', async (tool, minutes, words) => {

    await using machine = await installed(tool, tool.page + WAIT);

    using timers = holdTimers(minutes * 60_000);

    const session = await machine.login();

    expect(timers.held).toHaveLength(1);
    timers.held[0]!();

    const error = await failure(session.done);

    expect(error.code).toBe('timed_out');
    expect(error.message).toContain('within ' + minutes + ' minutes');
    expect(error.message).toContain(words);
    expect(alive(Number(await machine.read('pid')))).toBe(false);
});

test.each(BOTH)('%s has half a minute to show its page', async (_name, tool) => {

    // A link without the code is not enough.
    await using machine = await installed(tool, (tool === CODEX ? codexLink(CODEX_URL) : say('Opening browser to sign in…')) + WAIT);

    using timers = holdTimers(30_000);

    const login = failure(machine.login());

    while (timers.held.length === 0) await Bun.sleep(20);
    timers.held[0]!();
    expect(await login).toEqual({ code: 'sign_in_failed', message: expect.stringContaining('did not show a sign-in link') });
});

test.each([
    [
        'may not use codes',
        CODEX,
        say('Error logging in with device code: device code login is not enabled for this Codex server. Use the browser login or verify the server URL.', 'err') + 'exit 1\n',
        'security settings of ChatGPT',
    ],
    ['is offline', CODEX, say(`Error logging in with device code: error sending request for url (${CODEX_URL})`, 'err') + 'exit 1\n', 'internet connection'],
    ['is refused', CODEX, CODEX.page + 'sleep 0.2\n' + say('Error logging in with device code: device auth failed with status 403 secret', 'err') + 'exit 1\n', 'did not finish'],
    ['is offline', CLAUDE, say("Couldn't log in: Unable to connect to the API (ECONNREFUSED)", 'err') + 'exit 1\n', 'internet connection'],
    // Without this, the page would ask for the sign-in again and nobody would know why.
    ['leaves nothing behind', CLAUDE, CLAUDE.page + 'sleep 0.2\n', 'could not find the sign-in'],
    ['leaves nothing behind', CODEX, CODEX.page + 'sleep 0.2\n', 'could not find the sign-in'],
] as const)('says what is wrong when the sign-in %s', async (_name, tool, login, words) => {

    await using machine = await installed(tool, login);

    const error = await failure(machine.login().then((session) => session.done));

    expect(error.code).toBe('sign_in_failed');
    expect(error.message).toContain(words);
    expect(error.message).not.toMatch(/secret|https|status/);
});

test.each(BOTH)('%s signs in only with full paths', async (_name, tool) => {

    await using machine = await installed(tool, tool.page + WAIT);

    expect((await failure(tool.tool.login!({ ...machine.setup, executable: 'tool' }))).code).toBe('cli_missing');
    expect((await failure(tool.tool.login!({ ...machine.setup, loginHome: 'home' }))).code).toBe('cli_broken');
    expect(await tool.tool.isStored!({ loginHome: 'home' })).toBe(false);
});

test('a link in place of the folder of the sign-in is not followed', async () => {

    await using machine = await installed(CLAUDE, CLAUDE.page + WAIT);

    await mkdir(join(machine.root, 'elsewhere'));
    await symlink(join(machine.root, 'elsewhere'), join(machine.root, '.claude'));

    const error = await failure($$claudeCode.login!({ ...machine.setup, runAs: { uid: process.getuid!(), gid: process.getgid!() } }));

    expect(error.message).toContain('cannot use the home folder');
});

test.each([
    ['both tokens', CLAUDE, CLAUDE.signedIn, true],
    ['only the one that renews it', CLAUDE, { claudeAiOauth: { refreshToken: 'refresh' } }, true],
    ['only the one for now', CLAUDE, { claudeAiOauth: { accessToken: 'access', refreshToken: '' } }, true],
    ['empty tokens', CLAUDE, { claudeAiOauth: { accessToken: '', refreshToken: '' } }, false],
    ['something else for a token', CLAUDE, { claudeAiOauth: { accessToken: 1, refreshToken: { a: 1 } } }, false],
    ['nothing in the sign-in', CLAUDE, { claudeAiOauth: null }, false],
    ['a sign-in of another kind', CLAUDE, { mcpOAuth: { accessToken: 'access' } }, false],
    ['both tokens', CODEX, CODEX.signedIn, true],
    ['only the one that renews it', CODEX, { tokens: { refresh_token: 'refresh' } }, true],
    ['only the one for now', CODEX, { tokens: { access_token: 'access' } }, true],
    ['an API key', CODEX, { auth_mode: 'apikey', OPENAI_API_KEY: 'key' }, true],
    ['only the name of the account', CODEX, { OPENAI_API_KEY: '', tokens: { id_token: 'id', account_id: 'account', access_token: '' } }, false],
    ['nothing in the sign-in', CODEX, { OPENAI_API_KEY: null, tokens: null }, false],
    ['a list', CODEX, [], false],
    ['no object', CODEX, 'text', false],
    ['null', CODEX, null, false],
])('a file with %s is a sign-in or not (%#)', async (_name, tool, content, signedIn) => {

    await using machine = await installed(tool, '');

    await machine.install(tool.file, JSON.stringify(content));
    // On the computer of its owner, any account will do.
    expect(await tool.tool.isStored!({ loginHome: machine.root })).toBe(signedIn);
});

const ACCOUNTS: [string, Tool, object, boolean][] = [
    ...['pro', 'max'].map((plan): (typeof ACCOUNTS)[number] => ['the Claude plan ' + plan, CLAUDE, claudeSignIn(plan), true]),
    ...['team', 'enterprise', 'Max', '', null, undefined, ['max']].map((plan): (typeof ACCOUNTS)[number] => ['the Claude plan ' + plan, CLAUDE, claudeSignIn(plan), false]),
    ...['free', 'go', 'plus', 'pro', 'prolite', 'promax'].map((plan): (typeof ACCOUNTS)[number] => ['the ChatGPT plan ' + plan, CODEX, codexSignIn(plan), true]),
    ...['team', 'business', 'enterprise', 'edu', 'something_new', '', null, undefined].map((plan): (typeof ACCOUNTS)[number] => [
        'the ChatGPT plan ' + plan,
        CODEX,
        codexSignIn(plan),
        false,
    ]),
    ['an API key, which can belong to a workspace', CODEX, { auth_mode: 'apikey', OPENAI_API_KEY: 'key' }, false],
    ['no note about the account', CODEX, { tokens: { access_token: 'access' } }, false],
    ['a note that is none', CODEX, { tokens: { access_token: 'access', id_token: 'a.b.c' } }, false],
];

test.each(ACCOUNTS)('on a server for everybody, %s is good or not', async (_name, tool, content, good) => {

    await using machine = await installed(tool, 'touch "$HOME/started"\n');

    await machine.install(tool.file, JSON.stringify(content));
    expect(await machine.isStored()).toBe(good);

    if (good) return;

    // It does not even start the tool, which would fetch the settings of the organization.
    const { message } = await failure(tool.tool.check(machine.setup));

    expect(message).toContain('personal');
    expect(tool.tool.problem('sign_in_failed', { message })).toMatchObject({ title: 'Use a personal account', detail: message });
    expect(await Bun.file(join(machine.root, 'pid')).exists()).toBe(false);
});

test.each([
    ['Claude Code', CLAUDE, claudeSignIn('team')],
    ['Codex', CODEX, codexSignIn('business')],
] as const)('%s says that the account of an organization cannot sign in', async (_name, tool, signedIn) => {

    await using machine = await installed(tool, tool.page + until('confirmed') + store({ ...tool, signedIn }));

    const session = await machine.login();

    await machine.touch('confirmed');

    const { code, message } = await failure(session.done);

    expect(code).toBe('sign_in_failed');
    expect(message).toContain('has no personal');
    expect(await machine.isStored()).toBe(false);
});

const GOOD = JSON.stringify(CODEX.signedIn);

test.each<[string, (file: string) => unknown]>([
    ['nothing', () => {}],
    ['half of a sign-in', (file) => writeFile(file, GOOD.slice(0, -2))],
    ['an empty file', (file) => writeFile(file, '')],
    ['more than anybody needs', (file) => writeFile(file, GOOD + ' '.repeat(1024 * 1024))],
    ['a folder', (file) => mkdir(file)],
    // Whoever controls the home could point it at the sign-in of somebody else.
    [
        'a link',
        async (file) => {

            await writeFile(file + '.real', GOOD);
            await symlink(file + '.real', file);
        },
    ],
    // Reading it would wait for ever.
    ['a pipe', (file) => expect(spawnSync('mkfifo', [file]).status).toBe(0)],
])('%s in place of the file is no sign-in', async (_name, put) => {

    await using machine = await installed(CODEX, '');

    const file = join(machine.root, CODEX.file);

    await mkdir(dirname(file));
    await put(file);
    expect(await Promise.race([machine.isStored(), Bun.sleep(2000).then(() => 'stuck')])).toBe(false);
});

test('a link in place of the folder is no sign-in', async () => {

    await using machine = await installed(CODEX, '');

    await machine.install('somebody/auth.json', GOOD);
    await symlink(join(machine.root, 'somebody'), join(machine.root, '.codex'));
    expect(await Bun.file(join(machine.root, CODEX.file)).exists()).toBe(true);
    expect(await machine.isStored()).toBe(false);
});
