import { chown, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, test } from 'bun:test';

import { lend, takeBack } from './cli-process.ts';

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

    await takeBack(folder);
    expect(await owner()).toBe(other!);

    await takeBack(folder);
    expect(await owner()).toBe(gid);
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
            await takeBack(folder);
        }
    } finally {

        working = false;
        await others;
    }
});
