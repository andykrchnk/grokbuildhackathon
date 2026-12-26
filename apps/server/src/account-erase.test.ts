import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import { DELETE_WORD } from '@repo/types';
import type { AgentProvider } from '@repo/agent';

import { createAccountEraser } from './account-erase.ts';
import { ACCOUNTS_COLLECTION, createAccounts } from './accounts.ts';
import { createCleanUp } from './clean-up.ts';
import { createMemoryStore } from './connection-store.ts';
import { $$designs, DESIGNS_COLLECTION, type DesignDocument } from './designs.ts';
import { startServer, whileSignedIn } from './http.ts';
import { appRouter, createApp, createContext, type ServerContext } from './index.ts';
import { KEEP_REMOVED_MS } from './limits.ts';
import { MESSAGES_COLLECTION } from './messages.ts';
import { createRoom, type Space } from './room.ts';
import { TEAMS_COLLECTION } from './saved-teams.ts';
import { createSigner } from './signed-cookies.ts';
import { createSnapshots } from './snapshots.ts';
import { testBackends, type TestDatabase } from './test-db.ts';

import type { Workspace } from './access.ts';
import type { Connections } from './connections.ts';

/** Every collection that can hold something of an account, besides its provider and key, which the connections forget. */
const COLLECTIONS = [ACCOUNTS_COLLECTION, DESIGNS_COLLECTION, MESSAGES_COLLECTION, TEAMS_COLLECTION, 'experimentHeads', 'experimentSnapshots.files', 'experimentSnapshots.chunks'];

const SESSION_SECRET = 's'.repeat(40);

/** Sign-in with GitHub is set up. */
const GITHUB = { GITHUB_CLIENT_ID: 'client', GITHUB_CLIENT_SECRET: 'client-secret', PUBLIC_URL: 'http://localhost:5175' };

const message = (experimentId: string, sessionId: string) =>
    ({ type: 'agent.message', message: 'Done', eventId: crypto.randomUUID(), timestamp: new Date().toISOString(), experimentId, sessionId }) as const;

for (const backend of testBackends()) {

    (backend.available ? describe : describe.skip)('erasing on ' + backend.name, () => {

        let database: TestDatabase;

        let root: string;

        let logs: ReturnType<typeof spyOn>[];

        beforeEach(async () => {

            database = await backend.open();
            root = await mkdtemp(join(tmpdir(), 'erase-'));
            logs = [spyOn(console, 'error').mockImplementation(() => {}), spyOn(console, 'log').mockImplementation(() => {})];
        });

        afterEach(async () => {

            for (const log of logs) log.mockRestore();
            await database.close();
            await rm(root, { recursive: true, force: true });
        });

        /** Everything stored: the documents of all collections and the files with their content. */
        async function everything() {

            const documents = await Promise.all(COLLECTIONS.map(async (name) => [name, await database.db.collection(name).find({}).toArray()] as const));

            const entries = await readdir(root, { recursive: true, withFileTypes: true });

            const files = await Promise.all(
                entries
                    .filter((entry) => entry.isFile())
                    .map((entry) => join(entry.parentPath, entry.name))
                    .sort()
                    .map(async (path) => [relative(root, path), (await readFile(path)).toString('base64')] as const),
            );

            return { documents, files, copies: entries.filter((entry) => entry.name.startsWith('.restore-')).length };
        }

        /** What one process of the server holds, over the same files and database as the ones before it. */
        async function boot() {

            const { db } = database;

            const work = { isLong: false };

            const stopped = Promise.withResolvers<void>();

            const provider: AgentProvider = {
                async *run({ workspace, experimentId, sessionId }) {

                    if (work.isLong) await stopped.promise;

                    // Also a run that was told to stop still writes something.
                    await writeFile(join(workspace, 'design.ts'), '// ' + sessionId);
                    yield message(experimentId, sessionId);
                },
                async cancel() {

                    // A tool needs a moment to end.
                    setTimeout(stopped.resolve, 30);
                },
            };

            const snapshots = createSnapshots(db, root);

            const context = { ...createContext(root, provider, undefined, undefined, snapshots), db };

            const accounts = createAccounts(db, { adminGithubIds: new Set(), max: 10 });

            await accounts.load();

            const forgotten: string[] = [];

            let isBroken = false;

            const connections = {
                async forgetUser(user: string) {

                    if (isBroken) throw new Error('The folder could not be deleted');
                    forgotten.push(user);
                },
            } as unknown as Connections;

            const from = { store: context.store, snapshots, db };

            const eraser = createAccountEraser({ ...from, accounts, places: context.places, sessions: context.sessions, connections });

            const as = (workspace: Workspace) => appRouter.createCaller({ ...context, user: workspace === 'team' ? 'admin' : workspace, workspace } satisfies ServerContext);

            async function send(workspace: Workspace, designId: string) {

                return as(workspace).agent.sendMessage({ designId, clientMessageId: crypto.randomUUID(), message: 'Design a lever' });
            }

            /** One more project, also for an account that has as many as it may start. */
            const create = (workspace: Workspace, name: string) => $$designs.create({ db, workspace, name });

            /** A project with a finished run. */
            async function project(workspace: Workspace) {

                const { id: designId } = await create(workspace, 'Lever');

                const { experimentId } = await send(workspace, designId);

                for (let attempt = 0; attempt < 300 && context.sessions!.isActive(experimentId); attempt++) await Bun.sleep(10);

                // The recorder stores the reply a moment after the run.
                while ((await as(workspace).chat.history({ designId })).at(-1)?.status === 'streaming') await Bun.sleep(10);

                return { designId, experimentId };
            }

            return { context, work, accounts, eraser, forgotten, from, as, send, create, project, breakConnections: (value: boolean) => (isBroken = value) };
        }

        const signUp = async (accounts: Awaited<ReturnType<typeof boot>>['accounts'], subject: string) => (await accounts.signIn({ provider: 'google', subject }))!._id;

        test('nothing of an account is left, and everybody else keeps everything', async () => {

            const { accounts, context, eraser, forgotten, as, create, project, send, work } = await boot();

            const ben = await signUp(accounts, 'ben');

            await project('team');
            await as('team').design.remove({ designId: (await project('team')).designId });
            await project(ben);

            for (const workspace of ['team', ben] as const) await as(workspace).team.save({ agents: [{ name: 'Builder', role: 'modeler' }] });

            const before = await everything();

            const ana = await signUp(accounts, 'ana');

            await project(ana);
            await as(ana).team.save({ agents: [{ name: 'Critic', role: 'reviewer' }] });
            await create(ana, 'Never used');
            await as(ana).design.remove({ designId: (await project(ana)).designId });

            // A copy restored from the database, as after a new deployment.
            const { experimentId } = await project(ana);

            await rm(join(root, experimentId), { recursive: true });
            await createSnapshots(database.db, root).open(experimentId);
            expect((await everything()).copies).toBe(1);

            const { id: designId } = await create(ana, 'Busy');

            work.isLong = true;
            await send(ana, designId);
            await eraser.erase(ana);

            expect(await everything()).toEqual(before);
            expect(forgotten).toEqual([ana]);
            expect(context.places.isFree(ana, 'run')).toBe(true);

            // The recorder of the run and its last save have nothing to write to any more.
            await Bun.sleep(100);
            expect(await everything()).toEqual(before);

            // The same person starts again with nothing.
            const again = await signUp(accounts, 'ana');

            expect(again).not.toBe(ana);
            expect(await as(again).design.list()).toEqual([]);
        });

        test('a request that is still being answered cannot leave anything behind, and later ones are refused', async () => {

            const { accounts, context, eraser, as } = await boot();

            const ana = await signUp(accounts, 'ana');

            const disk = Promise.withResolvers<Space>();

            const asked = Promise.withResolvers<void>();

            context.room = createRoom({ store: context.store }, { space: () => (asked.resolve(), disk.promise) });

            const creating = as(ana).design.create({ name: 'Late' });

            await asked.promise;

            let isErased = false;

            const erasing = eraser.erase(ana).then(() => (isErased = true));

            await Bun.sleep(60);
            expect(isErased).toBe(false);
            await expect(as(ana).design.create({ name: 'Later' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
            disk.resolve({ free: Infinity, total: Infinity });
            await creating;
            await erasing;
            expect((await everything()).documents.flatMap(([, documents]) => documents)).toEqual([]);
        });

        test('the event streams of the account end at once', async () => {

            const { accounts, context, eraser, project } = await boot();

            const ana = await signUp(accounts, 'ana');

            const { experimentId } = await project(ana);

            const app = createApp(context, () => ({ user: ana, workspace: ana }));

            const auth = { readSession: () => (accounts.get(ana) ? { workspace: ana } : undefined) } as unknown as Parameters<typeof whileSignedIn>[1]['auth'];

            const response = await whileSignedIn(new Request('http://localhost/trpc/agent.events?input=' + encodeURIComponent(JSON.stringify({ experimentId }))), {
                auth,
                places: context.places,
                respond: (request) => app.fetch(request),
            });

            expect(response.headers.get('content-type')).toContain('text/event-stream');

            const reading = response.text().catch(() => '');

            await eraser.erase(ana);
            // The regular look at the session comes only after 15 seconds.
            await Promise.race([reading, Bun.sleep(1000).then(() => Promise.reject(new Error('The stream is still open')))]);
        });

        test('a deletion that was interrupted is finished at the next start', async () => {

            const first = await boot();

            await first.project('team');

            const before = await everything();

            const ana = await signUp(first.accounts, 'ana');

            await first.project(ana);
            first.breakConnections(true);
            await expect(first.eraser.erase(ana)).rejects.toThrow();
            expect(first.accounts.get(ana)).toBeUndefined();
            expect(await everything()).not.toEqual(before);

            const second = await boot();

            expect(second.accounts.unfinished()).toEqual([ana]);
            await second.eraser.resume();
            expect(await everything()).toEqual(before);
            expect(second.accounts.unfinished()).toEqual([]);
        });

        /** Moves the removal of a design into the past. */
        const age = (designId: string, ms: number) =>
            database.db.collection<DesignDocument>(DESIGNS_COLLECTION).updateOne({ id: designId }, { $set: { deletedAt: new Date(Date.now() - ms) } });

        test('the clean-up erases what accounts removed long ago, never what the team removed, and runs once at a time', async () => {

            const { accounts, from, as, project } = await boot();

            const ana = await signUp(accounts, 'ana');

            const team = await project('team');

            const ben = await signUp(accounts, 'ben');

            const recent = await project(ana);

            const kept = await project(ben);

            for (const [workspace, { designId }] of [
                ['team', team],
                [ana, recent],
            ] as const)
                await as(workspace).design.remove({ designId });

            await age(team.designId, 10 * KEEP_REMOVED_MS);
            await age(recent.designId, KEEP_REMOVED_MS - 60_000);

            const before = await everything();

            const old = await project(ana);

            await as(ana).design.remove(old);
            await age(old.designId, KEEP_REMOVED_MS + 60_000);

            let tidied = 0;

            const cleanUp = createCleanUp({ ...from, connections: { tidy: async () => void (await Bun.sleep(20), tidied++) } });

            await Promise.all([cleanUp(), cleanUp()]);
            expect(tidied).toBe(1);
            expect(await everything()).toEqual(before);
            await expect(as(ana).design.restore(old)).rejects.toMatchObject({ code: 'NOT_FOUND' });

            for (const [workspace, { designId }] of [
                ['team', team],
                [ana, recent],
            ] as const)
                expect(await as(workspace).design.restore({ designId })).toMatchObject({ id: designId });

            expect(await as(ana).design.list()).toMatchObject([{ id: recent.designId }]);
            expect(await as(ben).design.list()).toMatchObject([{ id: kept.designId }]);
        });

        /** The whole server, over the same files and database. A developer's server that is connected to the database of another one looks like this too. */
        const start = async (env: Record<string, string>) =>
            startServer({
                env: { ALLOWED_USERS: 'admin:' + (await Bun.password.hash('correct horse battery')), SESSION_SECRET, ...env },
                db: database.db,
                closeDb: async () => undefined,
                root,
                snapshots: createSnapshots(database.db, root),
                hostname: '127.0.0.1',
                port: 0,
                connections: {
                    place: 'server',
                    store: createMemoryStore(),
                    grok: { find: async () => ({ problem: { code: 'cli_missing', title: 'Not here', detail: '', steps: [] } }), forget: async () => {} },
                },
            });

        /** An account that is being deleted, and one with a design it removed long ago. */
        async function leaveWork({ accounts, project, as }: Awaited<ReturnType<typeof boot>>) {

            const ana = await signUp(accounts, 'ana');

            const ben = await signUp(accounts, 'ben');

            await project(ana);
            await accounts.beginDeletion(ana);

            const old = await project(ben);

            await as(ben).design.remove(old);
            await age(old.designId, KEEP_REMOVED_MS + 1000);

            return { ben };
        }

        for (const [where, env] of [
            ['in production', { NODE_ENV: 'production' }],
            ['with a service', GITHUB],
        ] as const)
            test('a server ' + where + ' finishes deletions when it starts and cleans up after it', async () => {

                const first = await boot();

                await first.project('team');

                const before = await everything();

                const { ben } = await leaveWork(first);

                const server = await start(env);

                try {

                    const accountsLeft = await database.db.collection<{ _id: string }>(ACCOUNTS_COLLECTION).find({}).toArray();

                    expect(accountsLeft.map(({ _id }) => _id)).toEqual([ben]);

                    for (let attempt = 0; attempt < 200 && (await database.db.collection(DESIGNS_COLLECTION).countDocuments({})) > 1; attempt++) await Bun.sleep(10);

                    const { documents, files } = await everything();

                    expect(files).toEqual(before.files);
                    expect(documents.slice(1)).toEqual(before.documents.slice(1));
                } finally {

                    await server.stop(true);
                }
            });

        test('a server for development without a service leaves the records of accounts alone', async () => {

            await leaveWork(await boot());

            const before = await everything();

            const server = await start({});

            try {

                // The clean-up of a server that has one runs right after the start.
                await Bun.sleep(100);
                expect(await everything()).toEqual(before);
            } finally {

                await server.stop(true);
            }
        });

        test('people delete their account at once wherever they can sign in, also during development', async () => {

            const { accounts, project } = await boot();

            await project('team');

            const before = await everything();

            const { _id: ana } = (await accounts.signIn({ provider: 'github', subject: '7' }))!;

            await project(ana);

            const server = await start(GITHUB);

            try {

                const now = Math.floor(Date.now() / 1000);

                const response = await fetch(new URL('/auth/account/delete', server.url), {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/json',
                        cookie: 'tendon_session=' + createSigner(SESSION_SECRET).seal({ username: ana, exp: now + 60, at: now }),
                    },
                    body: JSON.stringify({ username: ana, word: DELETE_WORD }),
                });

                expect(await response.json()).toEqual({ ok: true });
                expect(await everything()).toEqual(before);
            } finally {

                await server.stop(true);
            }
        });
    });
}
