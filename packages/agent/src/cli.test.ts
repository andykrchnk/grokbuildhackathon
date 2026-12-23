import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import type { AgentRequest } from '@repo/types';

import { alive, computer, events, failure, say } from './cli-fixture.ts';
import { describeProblems } from './cli-problems.ts';
import { capture, cleanEnvironment } from './cli-process.ts';
import { defineTool } from './cli.ts';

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

    return { read, ending: () => ended };
}

const MODELS = [{ id: 'small', label: 'Small', detail: 'For small toys' }];

const $$toy = defineTool({
    problems,
    version: /^toy (\d+\.\d+\.\d+)$/m,
    oldest: '1.10.0',
    folders: ['.toy/bin'],
    keep: ['TOY_HOME'],
    set: { TOY_QUIET: '1' },
    signIn: { args: ['whoami'], read: ({ diagnosis }) => (/^signed in/m.test(diagnosis) ? true : /^nobody/m.test(diagnosis) ? false : undefined) },
    models: MODELS,
    launch: ({ request, model }) => ({ args: ['run', ...(model ? ['--model', model] : [])], input: request.message ?? '' }),
    reader: createReader,
});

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

    return Object.assign(machine, { workspace, setup, provider, work });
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

    const launch = { args: [], cwd: machine.root, env: { PATH: '/usr/bin:/bin' } };

    const long = 'Ein Rad: ø 20 mm\n'.repeat(20_000);

    const reads = await machine.install('reads', '#!/bin/sh\ncat > prompt\n');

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

    const question = $$toy.check(toy.setup, AbortSignal.timeout(500));

    await expect(question).rejects.toThrow(expect.objectContaining({ name: 'TimeoutError' }));
    expect(alive(Number(await readFile(join(toy.root, 'pid'), 'utf8')))).toBe(false);
});

// Whoever stops the server with Ctrl+C, or restarts it, does not want to pay for a run that nobody sees.
test.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)('a tool ends together with a server that gets %s', async (signal) => {

    await using toy = await workshop({ whoami: 'echo $$ > "$HOME/pid"\nexec sleep 60\n' });

    const script = [
        `import { start } from ${JSON.stringify(join(import.meta.dir, 'cli-process.ts'))};`,
        `start(${JSON.stringify({ executable: toy.setup.executable, args: ['whoami'], cwd: toy.root, env: { HOME: toy.root, PATH: '/usr/bin:/bin' } })});`,
        'setTimeout(() => {}, 60_000);',
    ].join('\n');

    const server = Bun.spawn([process.execPath, '-e', script], { stdout: 'ignore', stderr: 'inherit' });

    const pid = async () => Number(await readFile(join(toy.root, 'pid'), 'utf8').catch(() => 0));

    while (!(await pid())) await Bun.sleep(20);

    expect(alive(await pid())).toBe(true);
    server.kill(signal);
    await server.exited;
    expect(server.signalCode).toBe(signal);

    for (let tries = 0; alive(await pid()) && tries < 50; tries++) await Bun.sleep(20);
    expect(alive(await pid())).toBe(false);
});
