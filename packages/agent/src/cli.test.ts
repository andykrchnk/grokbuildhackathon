import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import type { AgentRequest } from '@repo/types';

import { alive, AWAY, computer, events, failure, LEAVES_LATE, LEAVING, say } from './cli-fixture.ts';
import { describeProblems } from './cli-problems.ts';
import { capture, cleanEnvironment } from './cli-process.ts';
import { defineTool, type CliDefinition } from './cli.ts';

import type { CliEvent, Ending, Shown } from './cli-run.ts';
import type { CliRunOptions } from './index.ts';

// A tool that does not exist, to test what every tool gets for free.

const problems = describeProblems(
    { name: 'Toy Builder', service: 'Toy', command: 'toy', install: 'install-toy', signIn: '', docsUrl: 'https://toy.test/docs' },
    {
        failures: { asleep: { code: 'provider_failed', title: 'The toy sleeps', message: 'The toy sleeps until %.' } },
        signs: [[/asleep until (\d+)/, 'asleep']],
    },
);

function createReader() {

    let ended: Ending | undefined;

    function* read(event: CliEvent): Generator<Shown> {

        if (event.type === 'say') yield { type: 'agent.message', message: String(event.text) };

        if (event.type === 'end') ended = 'complete';

        if (event.type === 'failed') ended = 'failed';
    }

    return { read, answer: () => undefined, ending: () => ended };
}

const MODELS = [{ id: 'small', label: 'Small', detail: 'For small toys' }];

const TOY: CliDefinition = {
    problems,
    version: /^toy (\d+\.\d+\.\d+)$/m,
    oldest: '1.10.0',
    folders: ['.toy/bin'],
    keep: ['TOY_HOME'],
    set: { TOY_QUIET: '1' },
    signIn: { args: ['whoami'], read: ({ diagnosis }) => (/^signed in/m.test(diagnosis) ? true : /^nobody/m.test(diagnosis) ? false : undefined) },
    models: MODELS,
    launch: ({ request, model, scratch }) => ({ args: ['run', ...(model ? ['--model', model] : [])], input: request.message ?? '', env: { TOY_SCRATCH: scratch } }),
    reader: createReader,
};

const $$toy = defineTool(TOY);

type Script = { version?: string; whoami?: string; run?: string };

function script({ version = say('toy 1.10.2'), whoami = say('signed in as somebody', 'err'), run = events({ type: 'end' }) }: Script = {}) {

    return `#!/bin/sh\ncase "$1" in\n--version)\n${version};;\nwhoami)\n${whoami};;\n*)\n${run};;\nesac\n`;
}

async function workshop({ options, ...scripts }: Script & { options?: Partial<CliRunOptions> } = {}) {

    const machine = await computer();

    const workspace = join(machine.root, 'design');

    await mkdir(workspace);

    const setup = { executable: await machine.install('.toy/bin/toy', script(scripts)), loginHome: machine.root };

    const provider = $$toy.create({ ...setup, ...options });

    const request: AgentRequest = {
        sessionId: 'session-1',
        experimentId: 'experiment-1',
        message: 'Make a car',
        instructions: 'Design rules.',
        task: { requirements: 'Make a car' },
        previousIterations: [],
        workspace,
    };

    async function work() {

        const seen = [];

        for await (const event of provider.run(request)) seen.push(event);

        return seen;
    }

    return Object.assign(machine, { workspace, setup, provider, request, work });
}

/** The IDs that programs wrote to a file in the home. None when a time limit ended them before that, so nothing of them is left either. */
async function noted(home: string, name: string) {

    const text = await readFile(join(home, name), 'utf8').catch(() => '');

    return (text.match(/\d+/g) ?? []).map(Number);
}

test('the environment says how the computer is set up and nothing about the server', () => {

    const env = {
        PATH: '/usr/bin:/bin',
        USER: 'somebody',
        LC_ALL: 'C',
        XDG_CONFIG_HOME: '/x/config',
        SSL_CERT_FILE: '/x/cert.pem',
        https_proxy: 'http://proxy.test',
        TOY_HOME: '/x/toy',
        HOME: '/x/server',
        EMPTY: undefined,
        ANTHROPIC_API_KEY: 'secret',
        OPENAI_API_KEY: 'secret',
        XAI_API_KEY: 'secret',
        GEMINI_API_KEY: 'secret',
        MONGODB_URI: 'secret',
        SESSION_SECRET: 'secret',
        CLAUDECODE: '1',
        CLAUDE_CODE_SSE_PORT: '1',
        MY_PATH: 'secret',
        PATH_TO_KEY: 'secret',
        NODE_OPTIONS: 'secret',
        DYLD_INSERT_LIBRARIES: 'secret',
        LD_PRELOAD: 'secret',
    };

    expect(cleanEnvironment({ executable: '/opt/toy/bin/toy', home: '/x/home', env, keep: ['TOY_HOME'], set: { TOY_QUIET: '1' } })).toEqual({
        PATH: '/usr/bin:/bin:/opt/toy/bin',
        USER: 'somebody',
        LOGNAME: 'somebody',
        LC_ALL: 'C',
        XDG_CONFIG_HOME: '/x/config',
        SSL_CERT_FILE: '/x/cert.pem',
        https_proxy: 'http://proxy.test',
        TOY_HOME: '/x/toy',
        TOY_QUIET: '1',
        HOME: '/x/home',
    });
});

test('without an environment a tool gets none of the server, and as another user not even its name', () => {

    const bare = cleanEnvironment({ executable: '/usr/local/bin/toy', home: '/x/home', runAs: { uid: 1, gid: 1 } });

    expect(bare).toEqual({ PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/x/home' });
});

test('a tool gets its prompt through stdin, also when it does not read it', async () => {

    await using machine = await computer();

    const launch = { args: [], env: { PATH: '/usr/bin:/bin', HOME: machine.root } };

    const long = 'Ein Rad: ø 20 mm\n'.repeat(20_000);

    const reads = await machine.install('reads', '#!/bin/sh\ncat > "$HOME/prompt"\n');

    expect(await capture({ ...launch, executable: reads, input: long }, 5000)).toMatchObject({ exit: { code: 0 }, late: false });
    expect(await readFile(join(machine.root, 'prompt'), 'utf8')).toBe(long);

    const leaves = await machine.install('leaves', '#!/bin/sh\nexit 3\n');

    expect(await capture({ ...launch, executable: leaves, input: long }, 5000)).toMatchObject({ exit: { code: 3 } });
});

test('a new tool works with nothing but its own description', async () => {

    await using toy = await workshop({
        run: `echo "$*" > args\ncat > prompt\n[ "$TOY_QUIET$HOME" = "1$(dirname "$PWD")" ] || exit 5\n` + events({ type: 'say', text: 'Hello' }, { type: 'end' }),
        options: { model: 'big' },
    });

    expect(await $$toy.find({ env: {}, home: toy.root, path: '', systemFolders: [] })).toEqual({ executable: toy.setup.executable, loginHome: toy.root });
    expect(await $$toy.check(toy.setup)).toEqual({ version: '1.10.2', signedIn: true, models: MODELS });
    expect((await toy.work()).map(({ type }) => type)).toEqual(['agent.started', 'agent.message']);
    expect(await readFile(join(toy.workspace, 'args'), 'utf8')).toBe('run --model big\n');
    expect(await readFile(join(toy.workspace, 'prompt'), 'utf8')).toBe('Make a car');
    expect(toy.provider.models?.map(({ id }) => id)).toEqual(['big', 'small']);
});

test('its own failures stand next to the common ones', async () => {

    await using toy = await workshop({ run: say('error: asleep until 7', 'err') + events({ type: 'failed' }) + 'exit 1\n' });

    const error = await failure(toy.work());

    expect(error).toEqual({ code: 'provider_failed', message: 'The toy sleeps until 7.' });
    expect($$toy.problem('provider_failed', { message: error.message }).title).toBe('The toy sleeps');
    // Starting this tool is all it takes to sign in, and installing it again updates it.
    expect($$toy.problem('not_signed_in').steps).toEqual(['toy']);
    expect($$toy.problem('cli_outdated').steps).toEqual(['install-toy']);
});

test.each([
    ['is too old', { version: say('toy 1.9.9') }, 'cli_outdated'],
    ['is another program', { version: say('a toy') }, 'cli_missing'],
    ['does not start', { version: 'exit 1\n' }, 'cli_broken'],
    ['gives an answer that is not known', { whoami: say('hm', 'err') }, 'cli_outdated'],
    ['cannot ask for the sign-in', { whoami: say('error: connection refused', 'err') + 'exit 1\n' }, 'unreachable'],
    ['crashes at the question', { whoami: 'exit 3\n' }, 'provider_failed'],
] as const)('explains a tool that %s', async (_name, scripts, code) => {

    await using toy = await workshop(scripts);

    expect((await failure($$toy.check(toy.setup))).code).toBe(code);
});

test('a wrong home is not a missing sign-in', async () => {

    await using toy = await workshop();

    expect(() => $$toy.create({ ...toy.setup, loginHome: 'home' })).toThrow('full path');
    expect(() => $$toy.create({ ...toy.setup, executable: 'toy' })).toThrow('Install it');
    expect(await failure($$toy.check({ ...toy.setup, loginHome: join(toy.root, 'typo') }))).toMatchObject({ code: 'cli_broken', message: expect.stringContaining('home folder') });

    await rm(toy.setup.executable);
    expect((await failure($$toy.check(toy.setup))).code).toBe('cli_missing');
});

test('a question that takes too long can be cancelled', async () => {

    await using toy = await workshop({ whoami: 'echo $$ > "$HOME/pid"\nexec sleep 60\n' });

    // Two programs in a row. A plain time limit does not survive the first one in Bun 1.3.14.
    const question = $$toy.check(toy.setup, AbortSignal.any([AbortSignal.timeout(500)]));

    await expect(question).rejects.toThrow(expect.objectContaining({ name: 'TimeoutError' }));
    expect((await noted(toy.root, 'pid')).filter(alive)).toEqual([]);
});

test('a question is asked in an empty private folder, where nobody can leave settings for the tool', async () => {

    const look = 'pwd >> "$HOME/folders"\nls -A | wc -l >> "$HOME/entries"\n';

    await using toy = await workshop({ version: look + say('toy 1.10.2'), whoami: look + say('signed in', 'err') });

    await $$toy.check(toy.setup);

    const folders = (await readFile(join(toy.root, 'folders'), 'utf8')).trim().split('\n');

    expect(folders).toHaveLength(2);
    expect(folders).not.toContain(tmpdir());
    expect((await readFile(join(toy.root, 'entries'), 'utf8')).trim().split(/\s+/)).toEqual(['0', '0']);

    for (const folder of folders) expect(await stat(folder).catch(() => 'gone')).toBe('gone');
});

test('a folder that a tool locked does not spoil its run and is removed as well', async () => {

    await using toy = await workshop({
        run:
            'echo "$TOY_SCRATCH" > "$HOME/scratch"\nmkdir -p "$TOY_SCRATCH/cache/deep"\ntouch "$TOY_SCRATCH/cache/deep/file"\nchmod -R a-w "$TOY_SCRATCH/cache"\n' +
            events({ type: 'end' }),
    });

    await toy.work();
    expect(await stat((await readFile(join(toy.root, 'scratch'), 'utf8')).trim()).catch(() => 'gone')).toBe('gone');
});

test('a tool that thinks in silence can have a longer limit of its own', async () => {

    await using toy = await workshop({ run: 'sleep 60\n' });

    const quick = defineTool({ ...TOY, idleMs: 200 }).create(toy.setup);

    const work = async () => {

        for await (const event of quick.run(toy.request)) expect(event.type).toBe('agent.started');
    };

    expect((await failure(work())).code).toBe('timed_out');
});

const HELLO = events({ type: 'say', text: 'Hello' });

const HANGS = AWAY + HELLO;

test.each([
    ['is cancelled', HANGS + 'wait\n', {}, 'cancel'],
    ['is cancelled while it starts more', LEAVING + HELLO + 'wait\n', {}, 'cancel'],
    ['is cancelled and needs a moment to stop', LEAVES_LATE + HELLO + 'wait\n', {}, 'cancel'],
    ['does not want to stop', "trap '' TERM\n" + HANGS + 'while :; do sleep 0.1; done\n', {}, 'cancel'],
    ['is silent for too long', HANGS + 'wait\n', { idleMs: 500 }, 'timed_out'],
    ['takes too long', HANGS + 'wait\n', { timeoutMs: 500 }, 'timed_out'],
    ['is done', HANGS + events({ type: 'end' }) + 'sleep 0.3\n', {}, undefined],
] as const)(
    'nothing that a tool started outlives it when it %s',
    async (_name, run, limits, end) => {

        await using toy = await workshop({ run, options: limits });

        const work = async () => {

            for await (const event of toy.provider.run(toy.request)) if (end === 'cancel' && event.type === 'agent.message') void toy.provider.cancel(toy.request.sessionId);
        };

        if (end === 'cancel') await expect(work()).rejects.toThrow(expect.objectContaining({ name: 'AbortError' }));
        else if (end) expect((await failure(work())).code).toBe(end);
        else await work();

        await Bun.sleep(50);

        expect((await noted(toy.root, 'away')).filter(alive)).toEqual([]);
    },
    10_000,
);

/** A server that has started a tool with a private folder. `more` is code that it runs before. */
async function server(toy: { root: string; setup: { executable: string } }, more = '') {

    const at = (name: string) => JSON.stringify(join(import.meta.dir, name));

    const script = [
        `import { start } from ${at('cli-process.ts')};`,
        `import { makeFolder } from ${at('cli-folder.ts')};`,
        more,
        `const TOY_SCRATCH = await makeFolder('toy-home');`,
        `start({ executable: ${JSON.stringify(toy.setup.executable)}, args: ['whoami'], cwd: TOY_SCRATCH, env: { HOME: ${JSON.stringify(toy.root)}, PATH: '/usr/bin:/bin', TOY_SCRATCH } });`,
        'setTimeout(() => {}, 60_000);',
    ].join('\n');

    const child = Bun.spawn([process.execPath, '-e', script], { stdout: 'ignore', stderr: 'inherit' });

    const read = async (name: string) => (await readFile(join(toy.root, name), 'utf8').catch(() => '')).trim();

    while (!(await read('pid'))) await Bun.sleep(20);

    return Object.assign(child, { read });
}

const READY = 'echo "$TOY_SCRATCH" > "$HOME/scratch"\necho $$ > "$HOME/pid"\nexec sleep 60\n';

const WAITS = AWAY + READY;

// Whoever stops the server with Ctrl+C, or restarts it, does not want to pay for a run that nobody sees.
test.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)('a tool ends together with a server that gets %s, and its folder is removed', async (signal) => {

    await using toy = await workshop({ whoami: WAITS });

    const host = await server(toy);

    const pids = [Number(await host.read('pid')), Number(await host.read('away'))];

    expect(pids.map(alive)).toEqual([true, true]);
    host.kill(signal);
    await host.exited;
    expect(host.signalCode).toBe(signal);

    for (let tries = 0; pids.some(alive) && tries < 50; tries++) await Bun.sleep(20);
    expect(pids.map(alive)).toEqual([false, false]);
    expect(await stat(await host.read('scratch')).catch(() => 'gone')).toBe('gone');
});

test('a server that ends while a tool starts more leaves nothing behind', async () => {

    await using toy = await workshop({ whoami: LEAVING + READY });

    const host = await server(toy);

    host.kill('SIGTERM');
    await host.exited;
    await Bun.sleep(50);
    expect((await noted(toy.root, 'away')).filter(alive)).toEqual([]);
});

test('a server that closes its connections first can finish that', async () => {

    await using toy = await workshop({ whoami: WAITS });

    const host = await server(
        toy,
        `process.once('SIGTERM', async () => { await Bun.sleep(200); await Bun.write(${JSON.stringify(join(toy.root, 'closed'))}, 'yes'); process.exit(0); });`,
    );

    const pid = Number(await host.read('pid'));

    host.kill('SIGTERM');
    expect(await host.exited).toBe(0);
    expect(await host.read('closed')).toBe('yes');
    expect(alive(pid)).toBe(false);
});

test.each([
    ['2026-12-23 10:40:08.512 ERROR something broke'],
    ['thread main panicked at src/exec.rs:512:9'],
    ['thread main panicked at src/main.rs:401:5'],
    ['read 503 files and 402 folders in 429 ms'],
])('a number in "%s" is no status code', (text) => {

    expect(problems.explain(text)).toBeUndefined();
});

test.each([
    ['HTTP 401', 'not_signed_in'],
    ['HTTP/1.1 503', 'provider_failed'],
    ['unexpected status 402', 'no_credit'],
    ['{"error":{"code":429}}', 'rate_limited'],
    ['Request rejected (429)', 'rate_limited'],
    ['statusCode: 502', 'provider_failed'],
    ['Error: 529 {"type":"error"}', 'provider_failed'],
    ['first line\n401 {"type":"error"}', 'not_signed_in'],
    ['Error: No space left on device (os error 28)', 'cli_broken'],
    ['ENOSPC: write failed after HTTP 401', 'cli_broken'],
] as const)('understands "%s"', (text, code) => {

    expect(problems.explain(text)?.code).toBe(code);
});
