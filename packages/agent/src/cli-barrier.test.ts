import { readFile, rename, stat, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { expect, test } from 'bun:test';

import { confine, processFilter } from './cli-barrier.ts';
import { computer } from './cli-fixture.ts';
import { command } from './cli-process.ts';

// Whether the kernel really holds a tool can only be tried as root on Linux: hosted-tools.test.ts does, and a
// server does at every start. Here the filter is read as the kernel would read it.

const USER = { uid: 2001, gid: 2002 };

const [X86, ARM] = [0xc000003e, 0xc00000b7];

const [ALLOWED, REFUSED, UNKNOWN] = [0x7fff0000, 0x00050001, 0x00050026];

/** The answer of the filter to one system call. */
function ask(architecture: number, call: number, firstArgument = 0) {

    const bytes = processFilter();

    const view = new DataView(bytes.buffer);

    const data = new Map([
        [0, call],
        [4, architecture],
        [16, firstArgument],
    ]);

    let value = 0;

    for (let index = 0; index * 8 < bytes.length; index++) {

        const [code, yes, no, operand] = [view.getUint16(index * 8, true), view.getUint8(index * 8 + 2), view.getUint8(index * 8 + 3), view.getUint32(index * 8 + 4, true)];

        if (code === 0x06) return operand;

        if (code === 0x20) value = data.get(operand)!;
        else if (code === 0x05) index += operand;
        else index += ({ 0x15: value === operand, 0x25: value > operand, 0x45: (value & operand) !== 0 } as Record<number, boolean>)[code] ? yes : no;
    }

    throw new Error('The filter has no end');
}

test.each([
    ['x86-64', X86, { clone: 56, others: [57, 58, 101, 311, 438, 425], usual: [0, 1, 41, 42, 59, 202] }],
    ['arm64', ARM, { clone: 220, others: [117, 271, 438, 425], usual: [63, 64, 98, 198, 203, 221] }],
])('with the filter a program starts threads and no process (%s)', (_name, architecture, { clone, others, usual }) => {

    // As the C library starts a thread, and a process with fork() and with posix_spawn().
    expect(ask(architecture, clone, 0x3d0f00)).toBe(ALLOWED);
    expect(ask(architecture, clone, 0x1200011)).toBe(REFUSED);
    expect(ask(architecture, clone, 0x4111)).toBe(REFUSED);

    // Its flags cannot be seen, so the program has to use the older call.
    expect(ask(architecture, 435)).toBe(UNKNOWN);
    expect(ask(architecture, 463)).toBe(UNKNOWN);
    expect(ask(architecture, 0x40000000 + 57)).toBe(UNKNOWN);

    for (const call of others) expect(ask(architecture, call)).toBe(REFUSED);

    // Files, the network and the start of the tool itself.
    for (const call of usual) expect(ask(architecture, call)).toBe(ALLOWED);
});

test('a program of another type gets nothing', () => {

    // 32-bit programs count their calls in another way.
    for (const call of [1, 2, 4, 11, 120]) expect(ask(0x40000003, call)).toBe(REFUSED);
});

test('a tool that needs no other program gets the filter, which nobody else can change', async () => {

    const { barrier, ...user } = confine(USER, '/x/tool');

    expect(user).toEqual(USER);
    expect(barrier).toHaveLength(1);
    expect(confine({ uid: 3, gid: 3 }, '/y/other').barrier).toEqual(barrier!);

    const file = barrier![0]!.slice('--seccomp-filter='.length);

    expect(new Uint8Array(await readFile(file))).toEqual(processFilter());
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(dirname(file))).mode & 0o777).toBe(0o700);
});

test('the filter is there at each start, also when it went away while the server runs', async () => {

    const user = confine(USER, '/x/tool');

    const file = () => user.barrier![0]!.slice('--seccomp-filter='.length);

    const first = file();

    expect(file()).toBe(first);

    await rename(first, first + '.away');
    expect(new Uint8Array(await readFile(file()))).toEqual(processFilter());
});

test('a tool with helpers can start itself and those that are there', async () => {

    await using machine = await computer();

    const tool = await machine.install('package/bin/tool', '');

    const helper = await machine.install('package/bin/helper', '');

    // Not what the tool only happens to be next to.
    await machine.install('package/bin/other', '');
    await symlink(tool, join(machine.root, 'tool'));

    const { barrier } = confine(USER, join(machine.root, 'tool'), ['helper', 'missing']);

    expect(barrier).toEqual(['--landlock-access=fs:execute', '--landlock-rule=path-beneath:execute:' + tool, '--landlock-rule=path-beneath:execute:' + helper]);
});

test('setpriv gets the barrier before the tool', () => {

    const user = confine(USER, '/x/tool');

    const words = command({ executable: '/x/tool', args: ['--seccomp-filter=/tmp/mine'], runAs: user }, 'linux');

    expect(words.slice(words.indexOf('setpriv'))).toEqual([
        'setpriv',
        '--reuid=2001',
        '--regid=2002',
        '--clear-groups',
        '--no-new-privs',
        ...user.barrier!,
        '/x/tool',
        '--seccomp-filter=/tmp/mine',
    ]);
});
