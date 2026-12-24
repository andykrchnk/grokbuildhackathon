import { chmod, readdir, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, expect, test } from 'bun:test';

import { computer, script, say, SIGNED_OUT } from './grok-fixture.ts';
import { environment } from './grok-process.ts';
import { shareRuntime } from './grok-runtime.ts';

/** What the real CLI does before it lists its models: a folder for the version, a list of the files and marks of this start. */
const UNPACKS = `r="$GROK_AGENT_HOST_RUNTIME_DIR"
if [ ! -f "$r/1d9e/.unpacked" ]; then
mkdir -p "$r/1d9e/node/bin"
echo program > "$r/1d9e/node/bin/node"
echo addon > "$r/1d9e/addon.node"
chmod 700 "$r/1d9e/node/bin/node"
chmod 600 "$r/1d9e/addon.node"
echo list > "$r/1d9e/.unpacked"
: > "$r/.lock-1d9e"
: > "$r/.host-1d9e"
fi
`;

let machine: Awaited<ReturnType<typeof computer>>;

const before = process.env.TMPDIR;

beforeEach(async () => {

    machine = await computer();
    // So that a test sees everything that stays behind.
    process.env.TMPDIR = machine.root;
});

afterEach(async () => {

    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;

    await machine[Symbol.asyncDispose]();
});

const modeOf = async (path: string) => (await stat(path)).mode & 0o777;

const left = async () => (await readdir(machine.root)).filter((name) => name !== 'opt');

const install = (models: string) => machine.install('opt/grok', script({ models }));

test('unpacks the program once, for everybody to read and nobody to change', async () => {

    const runtime = (await shareRuntime({ executable: await install(UNPACKS + say(SIGNED_OUT)) }))!;

    expect(dirname(runtime)).toBe(tmpdir());
    expect(await readdir(runtime)).toEqual(['1d9e']);
    expect(await modeOf(runtime)).toBe(0o755);
    expect(await modeOf(join(runtime, '1d9e/node/bin/node'))).toBe(0o755);
    expect(await modeOf(join(runtime, '1d9e/addon.node'))).toBe(0o644);

    // Nothing else stays, such as the homes it was tried in.
    expect(await left()).toHaveLength(1);
});

test('is not needed when the CLI is a single program, as on Linux', async () => {

    expect(await shareRuntime({ executable: await install(say(SIGNED_OUT)) })).toBeUndefined();
    expect(await left()).toEqual([]);
});

test.each([
    ['unpacks something else', 'mkdir -p "$GROK_AGENT_HOST_RUNTIME_DIR/1d9e"\n', 'did not unpack its program'],
    ['unpacks into the home', 'mkdir -p "$HOME/.grok/runtime"\n', 'did not unpack its program'],
    ['cannot unpack', 'echo "grok: No space left on device" >&2\nexit 1\n', 'the CLI ended with code 1: grok: No space left on device'],
    ['does not work with what is there', UNPACKS + 'if [ ! -f "$r/.host-1d9e" ]; then\necho "grok: Permission denied" >&2\nexit 1\nfi\n', 'code 1: grok: Permission denied'],
    ['still makes a copy of its own', UNPACKS + 'if [ ! -f "$r/.host-1d9e" ]; then mkdir -p "$HOME/.grok/runtime"; fi\n', 'a copy of its own'],
])('is not used and leaves nothing behind when the CLI %s', async (_name, models, reason) => {

    await expect(shareRuntime({ executable: await install(models) })).rejects.toThrow(reason);
    expect(await left()).toEqual([]);
});

test('is given up when the time is over', async () => {

    const signal = AbortSignal.timeout(50);

    await expect(shareRuntime({ executable: await install('sleep 20\n') }, signal)).rejects.toThrow('timed out');
    expect(await left()).toEqual([]);
});

test('is refused where another user could replace it', async () => {

    const executable = await install(UNPACKS);

    // Everybody may write here and rename what is there, as in a folder for temporary files without its sticky bit.
    await chmod(machine.root, 0o777);
    await expect(shareRuntime({ executable, runAs: { uid: 29_999, gid: 29_999 } })).rejects.toThrow('other users can replace');
    expect(await left()).toEqual([]);
});

// The other tests cannot switch users. This one runs while the image is built, where the server runs as root later.
const canSwitch = process.platform === 'linux' && process.getuid?.() === 0;

test.skipIf(!canSwitch)('root lets one system user unpack it and keeps the files, and another one can only run them', async () => {

    const log = await machine.install('log', '');

    // A single program that does the same as UNPACKS, because here the kernel refuses to start others. Then it notes whom
    // it ran as, whether Linux stops it before the server, and what it could do with the program.
    // The path of Node is spelled out, because the PATH of these users does not lead to it.
    const executable = await machine.install(
        'opt/grok',
        `#!${Bun.which('node')}
const fs = require('node:fs');
const folder = process.env.GROK_AGENT_HOST_RUNTIME_DIR + '/1d9e';
const program = folder + '/node/bin/node';
if (!fs.existsSync(folder + '/.unpacked')) {
    fs.mkdirSync(folder + '/node/bin', { recursive: true });
    fs.writeFileSync(program, 'program', { mode: 0o700 });
    fs.writeFileSync(folder + '/.unpacked', 'list');
}
let access = 'changeable';
try { fs.accessSync(folder + '/node', fs.constants.W_OK); } catch { access = 'locked'; }
const { error } = require('node:child_process').spawnSync('/bin/true');
fs.appendFileSync(${JSON.stringify(log)}, [process.getuid(), fs.readFileSync('/proc/self/oom_score_adj', 'utf8').trim(), fs.readFileSync(program, 'utf8'), access, error ? 'alone' : 'not alone'].join(' ') + '\\n');
`,
    );

    // They get through to these two, but do not see what else is there.
    await chmod(machine.root, 0o711);
    await chmod(executable, 0o755);
    await chmod(log, 0o666);

    const runtime = (await shareRuntime({ executable, runAs: { uid: 29_998, gid: 29_998 }, tryAs: { uid: 29_999, gid: 29_999 } }))!;

    expect(await readFile(log, 'utf8')).toBe('29998 1000 program changeable alone\n29999 1000 program locked alone\n');

    for (const path of ['', '1d9e', '1d9e/.unpacked', '1d9e/node/bin/node']) expect((await stat(join(runtime, path))).uid).toBe(0);
});

test('the CLI hears of the shared program only where there is one', () => {

    expect(environment('/home').GROK_AGENT_HOST_RUNTIME_DIR).toBeUndefined();
    expect(environment('/home', { runtime: '/shared' }).GROK_AGENT_HOST_RUNTIME_DIR).toBe('/shared');
});
