import { spawnSync } from 'node:child_process';
import { chown, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, test } from 'bun:test';

import { AgentError } from './agent-error.ts';
import { lend, takeBack } from './cli-process.ts';

import type { RunAs } from './index.ts';

const uid = process.getuid!();

const gid = process.getgid!();

// Only root can give files to another user, but everybody can give them to another group of their own.
const other = process.getgroups!().find((group) => group !== gid);

let folder: string;

beforeEach(async () => {

    folder = await mkdtemp(join(tmpdir(), 'lend-'));
    await chown(folder, uid, gid);
});

afterEach(() => rm(folder, { recursive: true, force: true }));

test.skipIf(other === undefined)('a folder belongs to the tool until the last run in it is over', async () => {

    const file = join(folder, 'design.ts');

    await writeFile(file, '');

    const user = { uid, gid: other! };

    const owner = async () => (await stat(file)).gid;

    await lend(folder, user);
    await lend(folder, user);
    expect(await owner()).toBe(other!);

    await takeBack(folder, user);
    expect(await owner()).toBe(other!);

    await takeBack(folder, user);
    expect(await owner()).toBe(gid);
});

test.skipIf(other === undefined)('two tools of a team share a folder until the first of them is done', async () => {

    const file = join(folder, 'design.ts');

    await writeFile(file, '');

    const [lead, specialist] = [
        { uid, gid },
        { uid, gid: other! },
    ];

    const state = async () => ({ group: (await stat(file)).gid, mode: (await stat(folder)).mode & 0o777 });

    await lend(folder, lead);
    expect(await state()).toEqual({ group: gid, mode: 0o700 });

    // At the same time, as the agents of a team start.
    await Promise.all([lend(folder, specialist), lend(folder, lead), lend(folder, specialist)]);
    expect(await state()).toEqual({ group: other!, mode: 0o770 });

    // One run of each is left.
    await Promise.all([takeBack(folder, specialist), takeBack(folder, lead)]);
    expect(await state()).toEqual({ group: other!, mode: 0o770 });

    await takeBack(folder, lead);
    expect(await state()).toEqual({ group: other!, mode: 0o700 });

    await takeBack(folder, specialist);
    expect(await state()).toEqual({ group: gid, mode: 0o700 });
});

test('a folder has no room for a third system user, and the two in it keep theirs', async () => {

    const users = [1, 2, 3].map((number) => ({ uid, gid: gid + number }));

    // At the same time, as the agents of a team start. Giving a file to a group of somebody else needs root, so the first
    // two may fail here, but never because of the third one.
    const answers = await Promise.allSettled(users.map((user) => lend(folder, user)));

    // In words for the user, so that another AI can take its task.
    expect(answers.map((answer) => answer.status === 'rejected' && answer.reason instanceof AgentError)).toEqual([false, false, true]);
    await expect(lend(folder, users[2]!)).rejects.toThrow('Only two different sign-ins');

    await Promise.allSettled(users.map((user) => takeBack(folder, user)));
    expect((await stat(folder)).mode & 0o777).toBe(0o700);
});

const isRoot = process.platform === 'linux' && uid === 0;

test.skipIf(!isRoot)('both system users read and write in a shared folder, and nobody else does', async () => {

    const [lead, specialist, stranger] = [61_001, 61_002, 61_003].map((id) => ({ uid: id, gid: id })) as [RunAs, RunAs, RunAs];

    await writeFile(join(folder, 'design.ts'), 'a design');

    const as = ({ uid: user }: RunAs, script: string) =>
        spawnSync('setpriv', ['--reuid=' + user, '--regid=' + user, '--clear-groups', '--no-new-privs', 'sh', '-c', script], { cwd: '/', encoding: 'utf8' });

    const read = (user: RunAs) => as(user, 'cat ' + join(folder, 'design.ts')).stdout;

    await lend(folder, lead);
    await lend(folder, specialist);

    expect([lead, specialist, stranger].map(read)).toEqual(['a design', 'a design', '']);
    expect(as(specialist, 'echo > ' + join(folder, 'note.txt')).status).toBe(0);

    await takeBack(folder, lead);
    expect([lead, specialist].map(read)).toEqual(['', 'a design']);

    await takeBack(folder, specialist);
    expect(read(specialist)).toBe('');
});

test('files can come and go while a folder is lent', async () => {

    await mkdir(join(folder, 'inner'));

    let working = true;

    const end = performance.now() + 1500;

    const others = Promise.all(
        Array.from({ length: 8 }, async (_, index) => {

            while (working) {

                const file = join(folder, index % 2 ? 'inner' : '', 'view-' + index + '.png');

                await writeFile(file, '');
                await rm(file);
            }
        }),
    );

    try {

        // Bounded by time as well, because each round takes far longer on a busy computer.
        for (let run = 0; run < 150 && performance.now() < end; run++) {

            await lend(folder, { uid, gid });
            await takeBack(folder, { uid, gid });
        }
    } finally {

        working = false;
        await others;
    }
});
