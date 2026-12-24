import { spawnSync } from 'node:child_process';
import { mkdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { AgentModelZod } from '@repo/types';

import { capture, command } from './cli-process.ts';
import { check, find } from './grok-cli.ts';
import { alive, computer, failure, say, script, SIGNED_OUT } from './grok-fixture.ts';
import { startFailure } from './grok-problems.ts';
import { environment, prepareHome } from './grok-process.ts';

const OWN = '.local/share/grokbuildhackathon';

type Machine = Awaited<ReturnType<typeof computer>>;

const look = ({ root }: Machine, env: Record<string, string> = {}) => find({ env, home: root, path: env.PATH ?? '', systemFolders: [join(root, 'opt')] });

test('finds the CLI in the order people install it', async () => {

    await using machine = await computer();

    // The last place first, so that every new one has to win.
    for (const folder of ['opt', OWN + '/.local/bin', '.local/bin', '.grok/bin', 'on-path']) {

        const executable = await machine.install(folder + '/grok', script());

        expect(await look(machine, { PATH: 'relative:' + join(machine.root, 'on-path') })).toEqual({ executable, loginHome: machine.root });
    }

    const chosen = await machine.install('elsewhere/my-grok', script());

    expect(await look(machine, { PATH: join(machine.root, 'on-path'), GROK_BIN: chosen })).toEqual({ executable: chosen, loginHome: machine.root });
});

test('uses the separate home only when it holds a sign-in', async () => {

    await using machine = await computer();

    await machine.install('opt/grok', script());

    expect((await look(machine)).loginHome).toBe(machine.root);
    await machine.signIn(OWN);
    expect((await look(machine)).loginHome).toBe(join(machine.root, OWN));
    expect((await look(machine, { GROK_LOGIN_HOME: '/srv/grok' })).loginHome).toBe('/srv/grok');
    expect((await look(machine, { GROK_LOGIN_HOME: 'srv/grok' })).problem?.code).toBe('cli_broken');
});

test('says how to install the CLI when there is none', async () => {

    await using machine = await computer();

    const { executable, problem } = await look(machine);

    expect(executable).toBeUndefined();
    expect(problem?.code).toBe('cli_missing');
    expect(problem?.steps[0]).toContain('https://x.ai/cli/install.sh');
});

test('a wrong GROK_BIN is reported and not replaced in silence', async () => {

    await using machine = await computer();

    await machine.install('opt/grok', script());

    for (const path of ['/nowhere/grok', 'grok', machine.root]) {

        const { executable, problem } = await look(machine, { GROK_BIN: path });

        expect(executable).toBeUndefined();
        expect(problem?.code).toBe('cli_missing');
        expect(problem?.detail).toContain('GROK_BIN');
    }
});

test('skips another program with the name grok', async () => {

    await using machine = await computer();

    await machine.install('on-path/grok', '#!/bin/sh\necho "grok 1.4.0"\n');

    const env = { PATH: join(machine.root, 'on-path') };

    expect((await look(machine, env)).problem).toMatchObject({ code: 'cli_missing', title: 'This is another program' });

    const executable = await machine.install('.grok/bin/grok', script());

    expect((await look(machine, env)).executable).toBe(executable);
});

test('tells why an installed CLI does not start', async () => {

    await using machine = await computer();

    await machine.install('on-path/grok', '#!/bin/sh\necho "grok 1.4.0"\n');
    await machine.install('.local/bin/grok', script(), 0o600);

    const { problem } = await look(machine, { PATH: join(machine.root, 'on-path') });

    expect(problem).toMatchObject({ code: 'cli_broken', title: 'Grok Build may not start' });
    expect(problem?.steps[0]).toStartWith('chmod +x ');
});

const setup = async (machine: Machine, content: string, mode?: number) => ({ executable: await machine.install('grok', content, mode), loginHome: machine.root });

test('check returns the version and at most six models, the default first', async () => {

    await using machine = await computer();

    await machine.signIn();

    const { version, signedIn, models } = await check(await setup(machine, script()));

    expect(version).toBe('2.0.21');
    expect(signedIn).toBe(true);
    expect(models.map(({ id }) => id)).toEqual(['grok-4.7', 'grok-4.6', 'grok-4.5', 'grok-4.4', 'grok-4.3', 'composer-2.5']);
    expect(models.map(({ recommended }) => recommended)).toEqual([true, undefined, undefined, undefined, undefined, undefined]);
    expect(models[0]?.label).toBe('Grok 4.7');
    models.forEach((model) => AgentModelZod.parse(model));
});

test('check does not offer the stand-in model of a signed-out CLI', async () => {

    await using machine = await computer();

    expect(await check(await setup(machine, script({ models: say(SIGNED_OUT) })))).toEqual({ version: '2.0.21', signedIn: false, models: [] });
});

test('a key gets a home without a sign-in, because the CLI prefers a sign-in', async () => {

    await using machine = await computer();

    await machine.signIn();

    const seen = join(machine.root, 'seen');

    const models = `echo "$HOME $XAI_API_KEY" > '${seen}'\nls "$HOME/.grok" >> '${seen}' 2>&1\necho 'You are using XAI_API_KEY.'\necho 'Available models:'\necho '  - grok-4.7'\n`;

    const { signedIn } = await check({ ...(await setup(machine, script({ models }))), apiKey: 'xai-key' });

    const [first = '', second] = (await readFile(seen, 'utf8')).split('\n');

    const [home = ''] = first.split(' ');

    expect(signedIn).toBe(true);
    expect(first).toEndWith(' xai-key');
    expect(home).not.toBe(machine.root);
    expect(second).not.toContain('auth.json');
    expect(await Bun.file(home).exists()).toBe(false);
});

test.each([
    ['missing', undefined, undefined, 'cli_missing', 'did not find'],
    ['not executable', script(), 0o600, 'cli_broken', 'not allowed to run'],
    ['for another processor', '\x7fELF garbage\0\0\0', 0o700, 'cli_broken', 'processor'],
    ['another program', '#!/bin/sh\necho "grok: a pattern matcher"\n', 0o700, 'cli_missing', 'not Grok Build'],
    ['crashing', '#!/bin/sh\necho "dyld: Library not loaded" >&2\nexit 134\n', 0o700, 'cli_broken', 'does not start'],
    ['killed', '#!/bin/sh\nkill -9 $$\n', 0o700, 'cli_broken', 'stopped Grok Build'],
    ['too old', script({ models: 'echo "error: unrecognized subcommand \'models\'" >&2\nexit 2\n' }), 0o700, 'cli_outdated', 'Update it'],
    ['failing to list models', script({ models: 'exit 3\n' }), 0o700, 'provider_failed', 'exit code 3'],
] as const)('check explains a CLI that is %s', async (_name, content, mode, code, words) => {

    await using machine = await computer();

    const options = content === undefined ? { executable: join(machine.root, 'grok'), loginHome: machine.root } : await setup(machine, content, mode);

    const error = await failure(check(options));

    expect(error.code).toBe(code);
    expect(error.message).toContain(words);
    expect(error.message).not.toContain(machine.root);
});

test('a command that hangs is stopped with everything it started', async () => {

    await using machine = await computer();

    const executable = await machine.install('grok', '#!/bin/sh\nsleep 60 &\necho $!\necho $$\nwait\n');

    // Long enough for the shell to print both on a busy computer.
    const { late, output } = await capture({ executable, args: [], env: environment(machine.root) }, 1500);

    const pids = output.trim().split('\n').map(Number);

    expect(late).toBe(true);
    expect(pids).toHaveLength(2);
    await Bun.sleep(50);
    expect(pids.map(alive)).toEqual([false, false]);
});

test('a cancelled command ends as a cancel', async () => {

    await using machine = await computer();

    const executable = await machine.install('grok', '#!/bin/sh\nexec sleep 60\n');

    const controller = new AbortController();

    setTimeout(() => controller.abort(), 100);

    await expect(check({ executable, loginHome: machine.root }, controller.signal)).rejects.toThrow(expect.objectContaining({ name: 'AbortError' }));
});

test('the environment holds nothing of the server', async () => {

    await using machine = await computer();

    process.env.GROK_TEST_SECRET = 'server-secret';

    try {

        const executable = await machine.install('grok', '#!/bin/sh\nenv\n');

        const { output } = await capture({ executable, args: [], env: environment(machine.root) }, 5000);

        expect(output).toContain('HOME=' + machine.root);
        expect(output).not.toContain('server-secret');
        expect(output).not.toContain('XAI_API_KEY');
    } finally {

        delete process.env.GROK_TEST_SECRET;
    }
});

test('another user is reached through setpriv', () => {

    const switched: [string, ...string[]] = ['setpriv', '--reuid=2001', '--regid=2002', '--clear-groups', '--no-new-privs', '/x/grok', 'models'];

    expect(command({ executable: '/x/grok', args: ['models'], runAs: { uid: 2001, gid: 2002 } }, 'darwin')).toEqual(switched);

    for (const platform of ['darwin', 'linux'] as const) expect(command({ executable: '/x/grok', args: ['models'] }, platform)).toEqual(['/x/grok', 'models']);
});

test('on a Linux server a tool gives way to the server when the memory is full', async () => {

    await using machine = await computer();

    // Stands for the program that only root can use.
    await machine.install('bin/setpriv', '#!/bin/sh\nwhile [ "${1#--}" != "$1" ]; do shift; done\nexec "$@"\n');

    const run = (path: string, executable: string, ...args: string[]) => {

        const [file, ...rest] = command({ executable, args, runAs: { uid: 2001, gid: 2002 } }, 'linux');

        const { status, stdout, stderr } = spawnSync(file, rest, { encoding: 'utf8', env: { PATH: path } });

        return { code: status, output: stdout, diagnosis: stderr };
    };

    const path = join(machine.root, 'bin') + ':/usr/bin:/bin';

    // The shell in between changes neither the arguments nor the exit code, also where the setting is missing.
    expect(run(path, '/bin/sh', '-c', 'echo "$1"; exit 7', 'sh', 'a "b" $HOME  c')).toEqual({ code: 7, output: 'a "b" $HOME  c\n', diagnosis: '' });

    if (process.platform === 'linux') expect(run(path, '/bin/cat', '/proc/self/oom_score_adj').output).toBe('1000\n');

    const { code, diagnosis } = run(join(machine.root, 'nothing'), '/x/grok');

    expect(startFailure({ exit: { code, signal: null }, diagnosis, heard: false, switched: true })?.message).toContain('setpriv');
});

test('the sign-in folder is made private', async () => {

    await using machine = await computer();

    const home = join(machine.root, 'new/home');

    await prepareHome(home);
    expect((await stat(join(home, '.grok'))).mode & 0o777).toBe(0o700);

    // One that exists stays as it is.
    await mkdir(join(machine.root, '.grok'), { mode: 0o755 });
    await writeFile(join(machine.root, '.grok/auth.json'), '{}');
    await prepareHome(machine.root, { uid: process.getuid!(), gid: process.getgid!() });
    expect(await readFile(join(machine.root, '.grok/auth.json'), 'utf8')).toBe('{}');

    // A link could lead to the sign-in of somebody else, which would then change its owner.
    await mkdir(join(machine.root, 'other'));
    await symlink(join(machine.root, '.grok'), join(machine.root, 'other/.grok'));
    await expect(prepareHome(join(machine.root, 'other'), { uid: process.getuid!(), gid: process.getgid!() })).rejects.toThrow('not a real folder');
});
