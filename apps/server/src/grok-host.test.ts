import { statSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { createComputerGrok, createServerGrok, GROK_UIDS, shareGrok, type ServerGrokOptions } from './grok-host.ts';
import { GROK_FOLDER_IDLE_MS, MAX_GROK_FOLDERS, minFreeBytes } from './limits.ts';
import { writeFakeGrok } from './test-providers.ts';

const folder = await mkdtemp(join(tmpdir(), 'grok-host-'));

const executable = await writeFakeGrok(folder);

afterAll(() => rm(folder, { recursive: true, force: true }));

const log: string[] = [];

const spies: { mockRestore(): void }[] = [];

beforeEach(() => {

    log.length = 0;

    for (const method of ['log', 'error'] as const) spies.push(spyOn(console, method).mockImplementation((...line: unknown[]) => void log.push(line.join(' '))));
});

afterEach(() => spies.splice(0).forEach((spy) => spy.mockRestore()));

const newHomes = async () => join(await mkdtemp(join(folder, 'data-')), 'grok-homes');

/** What the CLI leaves in a home after a run: its two copies of the conversation, and what the next run needs. */
async function leaveChat(home: string) {

    for (const path of ['.grok/agent-host/sessions/one/session.sqlite', '.grok/sessions/run/prompt_history.jsonl', '.grok/auth.json', '.grok/agent_id', '.grok/runtime/grok']) {

        await mkdir(dirname(join(home, path)), { recursive: true });
        await writeFile(join(home, path), 'fixture');
    }
}

const filesIn = async (home: string) =>
    (await readdir(home, { recursive: true, withFileTypes: true }))
        .filter((entry) => !entry.isDirectory())
        .map((entry) => entry.name)
        .sort();

const NO_CHAT = ['agent_id', 'auth.json', 'grok'];

const WITH_CHAT = [...NO_CHAT, 'prompt_history.jsonl', 'session.sqlite'];

/** Stands for a folder, also after it got another name. */
const inodeOf = (path: string) => statSync(path, { throwIfNoEntry: false })?.ino;

/** Where the program that everybody shares would be. */
const RUNTIME = join(folder, 'grok-runtime');

const isShared = async () => RUNTIME;

type RootOptions = Partial<ServerGrokOptions> & { owners?: Map<number, number>; share?: NonNullable<ServerGrokOptions['system']>['share'] };

/** A server that believes it is root. Remembers who got which folder and what was started. */
function rootServer(homes: string, { owners = new Map<number, number>(), share = isShared, ...options }: RootOptions = {}) {

    const commands: { file: string; args: readonly string[]; env: Record<string, string> }[] = [];

    const system = {
        async run(file: string, args: readonly string[], { env }: { env: Record<string, string> }) {

            commands.push({ file, args, env });

            return { stdout: 'grok 2.0.21 (fixture)\n', stderr: '' };
        },
        own: async (path: string, uid: number) => void owners.set(inodeOf(path)!, uid),
        async ownerOf(path: string) {

            const inode = inodeOf(path);

            return inode && (owners.get(inode) ?? 0);
        },
        share,
    } as unknown as NonNullable<ServerGrokOptions['system']>;

    return {
        grok: createServerGrok({ executable, homes, firstUid: 20_000, production: true, uid: 0, system, space: async () => ({ free: Infinity, total: Infinity }), ...options }),
        owners,
        commands,
    };
}

describe('Grok Build on a server that runs as root', () => {

    test('proves at the start that it runs as another user without the settings of the server', async () => {

        const homes = await newHomes();

        const { grok, commands } = rootServer(homes);

        expect(await grok.find('ana')).toEqual({ executable, loginHome: join(homes, 'u-ana') });
        await grok.find('ben');

        expect(commands).toHaveLength(1);
        expect(commands[0]!.file).toBe('setpriv');
        expect(commands[0]!.args.slice(0, 4)).toEqual(['--reuid=20000', '--regid=20000', '--clear-groups', '--no-new-privs']);
        expect(Object.keys(commands[0]!.env).sort()).toEqual(['GROK_DISABLE_AUTOUPDATER', 'HOME', 'PATH']);

        // Only looking makes no folder, and the trial leaves none.
        expect(await readdir(homes)).toEqual([]);
    });

    test('gives every user a private folder and a system user that stay theirs', async () => {

        const homes = await newHomes();

        const { grok, owners } = rootServer(homes);

        const names = ['ana', 'ben', 'eve', '..', '*'];

        const setups = await Promise.all(names.map((name) => grok.find(name, { prepare: true })));

        const users = setups.map((setup) => ('runAs' in setup ? setup.runAs : undefined));

        expect(new Set(users.map((user) => user?.uid)).size).toBe(names.length);
        expect(users.every((user) => user && user.uid >= 20_000 && user.gid === user.uid)).toBe(true);
        expect((await readdir(homes)).sort()).toEqual(['everybody', 'u-..', 'u-ana', 'u-ben', 'u-eve']);
        expect((await stat(homes)).mode & 0o777).toBe(0o711);
        expect((await stat(join(homes, 'u-ana'))).mode & 0o777).toBe(0o700);

        // Forgetting empties the folder. The system user stays taken, also after a restart.
        await writeFile(join(homes, 'u-ana/secret'), 'fixture');
        await grok.forget('ana');
        expect(await readdir(join(homes, 'u-ana'))).toEqual([]);

        const restarted = rootServer(homes, { owners }).grok;

        const added = await restarted.find('new', { prepare: true });

        expect(await restarted.find('ana', { prepare: true })).toEqual(setups[0]!);
        expect('runAs' in added && added.runAs?.uid).toBe(20_000 + names.length);
        await restarted.forget('nobody');
    });

    test('starts over with a folder that a crash left with root', async () => {

        const homes = await newHomes();

        const { grok, owners } = rootServer(homes);

        await grok.find('ana', { prepare: true });
        await writeFile(join(homes, 'u-ana/planted'), '');
        owners.delete(inodeOf(join(homes, 'u-ana'))!);

        const setup = await grok.find('ana', { prepare: true });

        expect('runAs' in setup && setup.runAs?.uid).toBe(20_000);
        expect(await readdir(join(homes, 'u-ana'))).toEqual([]);
    });
});

describe('Grok Build of the accounts that anybody can create', () => {

    const newId = () => crypto.randomUUID();

    const uidOf = (setup: Awaited<ReturnType<ReturnType<typeof rootServer>['grok']['find']>>) => ('runAs' in setup ? setup.runAs?.uid : undefined);

    test('gets a folder of its own, for the exact form of the ID only', async () => {

        const homes = await newHomes();

        const { grok } = rootServer(homes);

        const id = newId();

        const account = await grok.find('acct:' + id, { prepare: true });

        // A name from the settings can look like the folder of an account, and still gets another one.
        const named = await grok.find('a-' + id, { prepare: true });

        expect(account).toMatchObject({ loginHome: join(homes, 'a-' + id) });
        expect(named).toMatchObject({ loginHome: join(homes, 'u-a-' + id) });
        expect(uidOf(account)).not.toBe(uidOf(named));

        for (const wrong of [id.toUpperCase(), id.slice(1), id + '0', id + '/..', id + '\n', '../' + id, '', '..', id.replaceAll('-', '')])
            await expect(grok.find('acct:' + wrong)).rejects.toThrow('Unexpected');
    });

    test('has a limit for all together, and only folders in use count', async () => {

        const homes = await newHomes();

        const { grok } = rootServer(homes);

        const find = (id: string, limited = true) => grok.find('acct:' + id, { prepare: true, limited });

        const ids = Array.from({ length: MAX_GROK_FOLDERS }, newId);

        for (const id of ids.slice(1)) {

            await mkdir(join(homes, 'a-' + id), { recursive: true });
            await writeFile(join(homes, 'a-' + id, 'unpacked'), '');
        }

        // The last place, taken twice at the same time.
        const both = await Promise.all([find(ids[0]!), find(newId())]);

        expect(both.filter((setup) => 'loginHome' in setup)).toHaveLength(1);
        expect(both[1]).toMatchObject({ problem: { code: 'not_allowed', steps: [] } });
        expect(await readdir(homes)).toHaveLength(MAX_GROK_FOLDERS);

        // Whoever has a place keeps it, and the limit is not for the others.
        expect('loginHome' in (await find(ids[3]!))).toBe(true);
        expect('loginHome' in (await grok.find('ana', { prepare: true }))).toBe(true);
        expect('loginHome' in (await find(newId(), false))).toBe(true);
        await grok.forget('acct:' + ids[1]);
        expect('problem' in (await find(newId()))).toBe(true);
        await grok.forget('acct:' + ids[2]);
        expect('loginHome' in (await find(newId()))).toBe(true);
    });

    test('needs free space on the volume, unless it is there already', async () => {

        const homes = await newHomes();

        const asked: string[] = [];

        const total = 500e6;

        let free = minFreeBytes(total);

        const space = async (path: string) => {

            asked.push(path);

            return { free, total };
        };

        const { grok } = rootServer(homes, { space });

        const find = (id: string) => grok.find('acct:' + id, { prepare: true, limited: true });

        const [first, late] = [newId(), newId()];

        expect('loginHome' in (await find(first))).toBe(true);
        expect(asked).toEqual([homes]);
        await leaveChat(join(homes, 'a-' + first));

        free--;
        expect(await find(late)).toMatchObject({ problem: { code: 'not_allowed', steps: [] } });
        expect(await readdir(homes)).toEqual(['a-' + first]);

        // Signing in again takes no more room, and the limit is not for the team.
        expect('loginHome' in (await find(first))).toBe(true);
        expect('loginHome' in (await grok.find('ana', { prepare: true }))).toBe(true);
    });

    test('is gone for good with the account, and nobody else gets its system user', async () => {

        const homes = await newHomes();

        const { grok, owners } = rootServer(homes);

        const id = newId();

        const uid = uidOf(await grok.find('acct:' + id, { prepare: true }));

        await writeFile(join(homes, 'a-' + id, 'secret'), 'fixture');

        // One request was already on its way.
        const [, late] = await Promise.allSettled([grok.forget('acct:' + id, { forever: true }), grok.find('acct:' + id, { prepare: true })]);

        expect(late.status).toBe('rejected');
        expect(await readdir(homes)).toEqual(['gone-' + uid]);
        expect(await readdir(join(homes, 'gone-' + uid))).toEqual([]);

        // Again, as after a failure later in the deletion.
        await grok.forget('acct:' + id, { forever: true });
        await rootServer(homes, { owners }).grok.forget('acct:' + id, { forever: true });
        expect(await readdir(homes)).toEqual(['gone-' + uid]);

        expect(uidOf(await rootServer(homes, { owners }).grok.find('acct:' + newId(), { prepare: true }))).toBe(uid! + 1);
        expect(log.join('\n')).not.toContain(id);
    });

    test('leaves no folder at all where there are no system users', async () => {

        const homes = await newHomes();

        const grok = createServerGrok({ executable, homes, firstUid: 20_000, production: false, uid: 501 });

        const owner = 'acct:' + newId();

        await grok.find(owner, { prepare: true });
        await grok.forget(owner, { forever: true });
        await grok.forget(owner, { forever: true });
        expect(await readdir(homes)).toEqual([]);
    });

    test('is cleaned when nobody used it for a long time', async () => {

        const homes = await newHomes();

        const { grok } = rootServer(homes);

        const [idle, busy, recent] = [newId(), newId(), newId()];

        const age = async (name: string, ms: number) => {

            await writeFile(join(homes, name, 'unpacked'), '');
            await utimes(join(homes, name), new Date(), new Date(Date.now() - ms));
        };

        for (const owner of ['acct:' + idle, 'acct:' + busy, 'acct:' + recent, 'ana']) await grok.find(owner, { prepare: true });

        await mkdir(join(homes, 'gone-20099'));

        for (const name of ['a-' + idle, 'a-' + busy, 'u-ana', 'gone-20099']) await age(name, GROK_FOLDER_IDLE_MS + 60_000);
        await age('a-' + recent, GROK_FOLDER_IDLE_MS - 60_000);

        await grok.tidy!((owner) => owner === 'acct:' + busy);

        const left = await Promise.all((await readdir(homes)).sort().map(async (name) => [name, (await readdir(join(homes, name))).length] as const));

        expect(Object.fromEntries(left)).toEqual({ ['a-' + idle]: 0, ['a-' + busy]: 1, ['a-' + recent]: 1, 'gone-20099': 0, 'u-ana': 1 });

        // Every use starts the time again.
        await grok.find('acct:' + busy, { prepare: true });
        await grok.tidy!(() => false);
        expect(await readdir(join(homes, 'a-' + busy))).toHaveLength(1);
    });
});

describe('the conversations that the CLI keeps', () => {

    const owner = 'acct:' + crypto.randomUUID();

    test('are erased, and nothing else', async () => {

        const homes = await newHomes();

        const { grok } = rootServer(homes);

        const home = join(homes, owner.replace('acct:', 'a-'));

        // Without a folder there is nothing to do.
        await grok.forgetChats!(owner, () => false);

        await grok.find(owner, { prepare: true });
        await leaveChat(home);
        await grok.forgetChats!(owner, () => true);
        expect(await filesIn(home)).toEqual(WITH_CHAT);

        await grok.forgetChats!(owner, () => false);
        expect(await filesIn(home)).toEqual(NO_CHAT);
        expect((await readdir(join(home, '.grok'))).sort()).toEqual(['agent-host', 'agent_id', 'auth.json', 'runtime']);
        expect(await readdir(join(home, '.grok/agent-host'))).toEqual([]);
    });

    test('stay when a run begins just before they would go', async () => {

        const homes = await newHomes();

        const { grok } = rootServer(homes);

        const home = join(homes, 'u-ana');

        await grok.find('ana', { prepare: true });
        await leaveChat(home);

        let asked = 0;

        await grok.forgetChats!('ana', () => ++asked > 1);
        expect(asked).toBe(2);
        expect((await filesIn(home)).length).toBe(WITH_CHAT.length - 1);
    });

    test('are looked for in real folders only', async () => {

        const homes = await newHomes();

        const { grok } = rootServer(homes);

        const outside = await mkdtemp(join(folder, 'outside-'));

        await leaveChat(outside);

        for (const [name, link, target] of [
            ['ana', '.grok', '.grok'],
            ['ben', '.grok/agent-host', '.grok/agent-host'],
            ['eve', '.grok/sessions', '.grok/sessions'],
            ['max', '.grok/runtime', '.grok/runtime'],
        ] as const) {

            const path = join(homes, 'u-' + name, link);

            await grok.find(name, { prepare: true });
            await mkdir(dirname(path), { recursive: true });
            await symlink(join(outside, target), path);
            await grok.forgetChats!(name, () => false);
        }

        await grok.tidy!(() => false);
        expect(await filesIn(outside)).toEqual(WITH_CHAT);
        expect(log.join('\n')).not.toContain('Could not');
    });

    test('are erased every few hours for everybody who is not busy, which does not count as use', async () => {

        const homes = await newHomes();

        const { grok } = rootServer(homes);

        const busy = 'acct:' + crypto.randomUUID();

        const users = { [owner.replace('acct:', 'a-')]: owner, [busy.replace('acct:', 'a-')]: busy, 'u-ana': 'ana', everybody: '*' };

        const lastUse = new Date(Date.now() - GROK_FOLDER_IDLE_MS + 60 * 60_000);

        for (const [name, user] of Object.entries(users)) {

            await grok.find(user, { prepare: true });
            await leaveChat(join(homes, name));
            await utimes(join(homes, name), lastUse, lastUse);
        }

        // Not made for a user, so nobody knows whether it is in use.
        await leaveChat(join(homes, 'operator'));

        const asked = new Set<string>();

        await grok.tidy!((user) => {

            asked.add(user);

            return user === busy;
        });

        expect([...asked].sort()).toEqual(Object.values(users).sort());

        for (const name of Object.keys(users)) {

            // The copy of the program goes as well, see below.
            expect(await filesIn(join(homes, name))).toEqual(users[name] === busy ? WITH_CHAT : ['agent_id', 'auth.json']);
            expect((await stat(join(homes, name))).mtimeMs).toBe(lastUse.getTime());
        }

        expect(await filesIn(join(homes, 'operator'))).toEqual(WITH_CHAT);
    });
});

describe('the large program of Grok Build', () => {

    const hasCopy = async (home: string) => (await readdir(join(home, '.grok'))).includes('runtime');

    test('is unpacked once for everybody, by system users that nobody else gets', async () => {

        const homes = await newHomes();

        const calls: { runAs?: { uid: number; gid: number }; tryAs?: { uid: number; gid: number } }[] = [];

        const { promise: unpacked, resolve } = Promise.withResolvers<string>();

        const { grok } = rootServer(homes, {
            share: (options) => {

                calls.push(options);

                return unpacked;
            },
        });

        // The page asks how things stand and waits for nothing.
        expect(await grok.find('ana')).toEqual({ executable, loginHome: join(homes, 'u-ana') });
        expect(calls).toEqual([]);

        const setups = Promise.all(['ana', 'ben', 'acct:' + crypto.randomUUID()].map((user) => grok.find(user, { prepare: true })));

        // Looked at only now, so the ones above had to wait.
        expect(await Promise.race([setups, Bun.sleep(20)])).toBeUndefined();
        resolve(RUNTIME);

        for (const setup of await setups) expect(setup).toMatchObject({ runtime: RUNTIME, runAs: { uid: expect.any(Number) } });

        expect(await grok.runtime()).toBe(RUNTIME);

        await grok.tidy!(() => false);

        const [last, beforeLast] = [1, 2].map((place) => ({ uid: 20_000 + GROK_UIDS - place, gid: 20_000 + GROK_UIDS - place }));

        expect(calls).toMatchObject([{ executable, runAs: last, tryAs: beforeLast }]);
        expect(log.filter((line) => line.includes('unpacked copy'))).toEqual(['All users share one unpacked copy of Grok Build.']);
    });

    test('can fail, which takes Grok Build from nobody, and is tried again later', async () => {

        const homes = await newHomes();

        let isBroken = true;

        const { grok } = rootServer(homes, { share: () => (isBroken ? Promise.reject(new Error('the CLI ended with code 1: Permission denied')) : isShared()) });

        const setup = await grok.find('ana', { prepare: true });

        expect(setup).toMatchObject({ executable, loginHome: join(homes, 'u-ana'), runAs: { uid: 20_000 } });
        expect('runtime' in setup && setup.runtime).toBeFalsy();
        await grok.find('ben', { prepare: true });
        expect(log.filter((line) => line.includes('unpacked copy'))).toEqual([
            'Users cannot share one unpacked copy of Grok Build, so each of them gets a copy of about 350 MB on the volume: the CLI ended with code 1: Permission denied.',
        ]);

        // Their own copies are in use then.
        await leaveChat(join(homes, 'u-ana'));
        await grok.tidy!(() => false);
        expect(await hasCopy(join(homes, 'u-ana'))).toBe(true);

        isBroken = false;
        await grok.tidy!(() => false);
        expect(await hasCopy(join(homes, 'u-ana'))).toBe(false);
        expect(await grok.find('ana', { prepare: true })).toMatchObject({ runtime: RUNTIME });
    });

    test('is not needed on Linux, where the CLI is a single program and takes no room', async () => {

        const homes = await newHomes();

        const share = async () => undefined;

        const { grok } = rootServer(homes, { share, space: async () => ({ free: 218e6, total: 500e6 }) });

        for (const owner of ['acct:' + crypto.randomUUID(), 'ana']) {

            const setup = await grok.find(owner, { prepare: true, limited: true });

            expect(setup).toHaveProperty('loginHome');
            expect('runtime' in setup && setup.runtime).toBeFalsy();
        }

        expect(await grok.runtime()).toBeUndefined();

        // A copy from another version of the CLI goes.
        await leaveChat(join(homes, 'u-ana'));
        await grok.tidy!(() => false);
        expect(await hasCopy(join(homes, 'u-ana'))).toBe(false);
        expect(log.filter((line) => line.includes('copy'))).toEqual(['Grok Build is a single program here, so no user gets a copy of it.']);
    });

    test('needs room on the volume where it cannot be shared', async () => {

        const total = 500e6;

        const space = async () => ({ free: total / 2, total });

        const find = async (options: RootOptions) => rootServer(await newHomes(), { space, ...options }).grok.find('acct:' + crypto.randomUUID(), { prepare: true, limited: true });

        expect(await find({})).toMatchObject({ runtime: RUNTIME });
        expect(await find({ share: () => Promise.reject(new Error('broken')) })).toMatchObject({ problem: { code: 'not_allowed' } });
        expect('loginHome' in (await find({ share: () => Promise.reject(new Error('broken')), space: async () => ({ free: 50e9, total: 100e9 }) }))).toBe(true);
    });

    test('nobody fills the volume when it can no longer be shared, not even with a sign-in from before', async () => {

        const homes = await newHomes();

        const space = async () => ({ free: 218e6, total: 500e6 });

        const owners = new Map<number, number>();

        const member = 'acct:' + crypto.randomUUID();

        for (const owner of [member, 'ana']) await rootServer(homes, { space, owners }).grok.find(owner, { prepare: true });

        const { grok } = rootServer(homes, { space, owners, share: () => Promise.reject(new Error('broken')) });

        for (const owner of [member, 'ana', 'ben']) expect(await grok.find(owner, { prepare: true })).toMatchObject({ problem: { code: 'not_allowed' } });

        // Whoever still has a copy takes no more room.
        await mkdir(join(homes, 'u-ana/.grok/runtime'), { recursive: true });
        expect('loginHome' in (await grok.find('ana', { prepare: true }))).toBe(true);
    });

    test('leaves no older copy in a folder that is not in use', async () => {

        const homes = await newHomes();

        const { grok } = rootServer(homes);

        const users = { 'u-ana': 'ana', 'u-ben': 'ben', everybody: '*' };

        for (const [name, user] of Object.entries(users)) {

            await grok.find(user, { prepare: true });
            await leaveChat(join(homes, name));
        }

        await grok.tidy!((user) => user === 'ben');
        expect(await Promise.all(Object.keys(users).map((name) => hasCopy(join(homes, name))))).toEqual([false, true, false]);
        expect(await filesIn(join(homes, 'u-ana'))).toEqual(['agent_id', 'auth.json']);
        expect(log.join('\n')).not.toContain('Could not');
    });

    test('stays in each home where everybody runs as one system user, who could change it', async () => {

        const share = () => Promise.reject(new Error('must not be asked'));

        const system = {
            run: async () => ({ stdout: 'grok', stderr: '' }),
            ownerOf: async (path: string) => statSync(path, { throwIfNoEntry: false })?.uid,
            share,
        } as unknown as ServerGrokOptions['system'];

        const grok = createServerGrok({ executable, homes: await newHomes(), firstUid: 20_000, production: false, uid: 501, system });

        const setup = await grok.find('ana', { prepare: true });

        expect(setup).toHaveProperty('loginHome');
        expect('runtime' in setup && setup.runtime).toBeFalsy();
        expect(await grok.runtime()).toBeUndefined();
        await grok.tidy!(() => false);
        expect(log.join('\n')).not.toContain('unpacked copy');
    });

    test('is given up in the check before a deploy when the time is over', async () => {

        const signal = AbortSignal.abort();

        expect(await shareGrok({ executable, firstUid: 20_000, share: () => Promise.reject(signal.reason) }, signal)).toEqual({ isCopied: true });
        expect(log).toEqual([expect.stringContaining('on the volume: it took too long.')]);
    });
});

describe('the Grok Build of the operator', () => {

    test('gets a system user of its own on a server that runs as root', async () => {

        const homes = await newHomes();

        const { grok, commands } = rootServer(homes);

        const user = await grok.operatorUser();

        const ana = await grok.find('ana', { prepare: true });

        expect(user).toEqual({ uid: 20_000, gid: 20_000 });
        expect('runAs' in ana && ana.runAs?.uid).toBe(20_001);
        expect(await grok.operatorUser('/data/grok')).toEqual(user);

        // Started once as this user, who must not see the settings of the server, in the home it will have.
        const starts = commands.filter(({ env }) => !env.HOME!.endsWith('.trial'));

        expect(starts.map(({ env }) => env.HOME)).toEqual([join(homes, 'operator'), '/data/grok']);
        expect(starts.every(({ file, args }) => file === 'setpriv' && args[0] === '--reuid=20000' && args.includes(String(process.pid)))).toBe(true);
    });

    test('is refused where it could not be separated from the server', async () => {

        const run = () => Promise.reject(Object.assign(new Error('exit'), { code: 12 }));

        const seen = rootServer(await newHomes()).grok;

        const system = { run, own: async () => {}, ownerOf: async () => undefined } as unknown as ServerGrokOptions['system'];

        const hosted = createServerGrok({ executable, homes: await newHomes(), firstUid: 20_000, production: true, uid: 501 });

        await expect(hosted.operatorUser()).rejects.toThrow('does not run as root');
        await expect(rootServer(await newHomes(), { system }).grok.operatorUser()).rejects.toThrow('environment of the server would be readable');
        await expect(seen.operatorUser()).resolves.toBeDefined();
    });

    test('runs as the developer on the own computer', async () => {

        const grok = createServerGrok({ executable, homes: await newHomes(), firstUid: 20_000, production: false, uid: 501 });

        expect(await grok.operatorUser()).toBeUndefined();
    });
});

describe('Grok Build that cannot be offered on a server', () => {

    async function unavailable(options: Partial<ServerGrokOptions>) {

        const homes = await newHomes();

        const grok = createServerGrok({ executable, homes, firstUid: 20_000, production: true, uid: 501, ...options });

        const found = await grok.find('ana', { prepare: true });

        expect('problem' in found && found.problem).toMatchObject({ code: 'cli_missing', steps: [], docsUrl: 'https://github.com/andykrchnk/grokbuildhackathon#try-it' });

        // Users learn where else to go, the operator learns why.
        expect(JSON.stringify(found)).not.toContain(folder);

        return log.join('\n');
    }

    test('names the reason in the log only', async () => {

        expect(await unavailable({ executable: undefined })).toBe('');
        expect(await unavailable({})).toContain('does not run as root');
        expect(await unavailable({ production: false, executable: 'grok' })).toContain('absolute path');
        expect(await unavailable({ production: false, executable: join(folder, 'missing') })).toContain('missing');
    });

    test('because the system user could see the settings of the server', async () => {

        const system = {
            run: () => Promise.reject(Object.assign(new Error('exit'), { code: 12 })),
            own: async () => {},
            ownerOf: async () => undefined,
        } as unknown as ServerGrokOptions['system'];

        expect(await unavailable({ uid: 0, system })).toContain('environment of the server');
    });
});

test('names that could leave the folder are refused', async () => {

    const homes = await newHomes();

    const { grok } = rootServer(homes);

    for (const name of ['../ana', 'a/b', '', 'Ana', 'a'.repeat(41)]) await expect(grok.find(name)).rejects.toThrow('Unexpected');
});

test('on the own computer it is looked for again only after a moment', async () => {

    const home = await mkdtemp(join(folder, 'home-'));

    const grok = createComputerGrok({ env: { GROK_BIN: executable, GROK_LOGIN_HOME: home, PATH: '/usr/bin:/bin' }, home });

    const [first, second] = [grok.find('*'), grok.find('*')];

    expect(first).toBe(second);
    expect(await first).toEqual({ executable, loginHome: home });

    const missing = await createComputerGrok({ env: { GROK_BIN: join(folder, 'nothing') }, home }).find('*');

    expect('problem' in missing && missing.problem.code).toBe('cli_missing');
});
