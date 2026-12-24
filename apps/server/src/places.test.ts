import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import type { AgentProvider } from '@repo/agent';
import type { Iteration } from '@repo/types';
import { $$experiment, $$harness, $$stressTest } from '@repo/harness';

import { $$designs } from './designs.ts';
import { exportResponse } from './export.ts';
import { appRouter, createApp, createContext, type ServerContext } from './index.ts';
import { MAX_DESIGNS, MAX_SIGN_INS, MAX_STORED_BYTES, MAX_WAITING, maxClaudeSignIns, maxRuns, maxTools, minFreeBytes, PLACES, placesWith } from './limits.ts';
import { sizeOfExperiment } from './locate.ts';
import { MESSAGES_COLLECTION } from './messages.ts';
import { createPlaces, type Places, type Work } from './places.ts';
import { createRoom, type RoomOptions } from './room.ts';
import { createFakeDb } from './test-db.ts';

import type { Workspace } from './access.ts';

const ANA = 'acct:3f1c9a52-7d0e-4c1b-9a63-5b1f0c2d4e6f';

const BEN = 'acct:9a63c1b4-1111-4c1b-9a63-5b1f0c2d4e6f';

const EVA = 'acct:5b1f0c2d-2222-4c1b-9a63-5b1f0c2d4e6f';

const REFUSED = { code: 'TOO_MANY_REQUESTS' };

const ONE_PROJECT = { ...REFUSED, message: 'This demo has room for one project per person. Delete yours to start a new one.' };

const FULL = {
    ...REFUSED,
    message: 'Your project has reached the 25 MB this demo allows. You can still look at it and download it. To go on, delete it and start a new one.',
};

/** What a refused call throws, for calls that refuse at once. */
function refusalOf(call: () => unknown) {

    try {

        call();
    } catch (error) {

        return error;
    }
}

describe('places', () => {

    test('an account has its own number of places, and gets one back once', () => {

        const places = createPlaces();

        const leave = places.take(ANA, 'run');

        expect(refusalOf(() => places.take(ANA, 'run'))).toMatchObject({ ...REFUSED, message: expect.stringContaining('already have a run') });

        leave();

        const second = places.take(ANA, 'run');

        // The first run is long over, so it has nothing to give back any more.
        leave();
        expect(places.isFree(ANA, 'run')).toBe(false);
        second();
        expect(places.isFree(ANA, 'run')).toBe(true);
    });

    test('accounts never take the places of the team, whatever they do', () => {

        const places = createPlaces();

        const accounts = Array.from({ length: 50 }, () => `acct:${crypto.randomUUID()}` as const);

        for (const work of Object.keys(PLACES) as Work[]) {

            for (const account of accounts) while (places.isFree(account, work)) places.take(account, work);

            expect(places.isFree('team', work)).toBe(true);
        }
    });

    test('a computer with little memory does less at once, and always leaves a run to the team', () => {

        const small = placesWith(1e9),
            large = placesWith(8e9);

        expect([maxRuns(1e9), small.run.accounts]).toEqual([2, 1]);
        expect([maxRuns(8e9), large.run.accounts]).toEqual([3, 2]);
        // With 1 GB a specialist only works while no other run needs its place.
        expect([1e9, 2e9, 4e9, 8e9].map(maxTools)).toEqual([2, 2, 5, 14]);
        expect([maxClaudeSignIns(1e9), maxClaudeSignIns(8e9)]).toEqual([2, MAX_SIGN_INS]);

        for (const work of Object.keys(large) as Work[])
            expect((small[work] as { accounts?: number }).accounts ?? 0).toBeLessThanOrEqual((large[work] as { accounts?: number }).accounts ?? 0);
    });

    test('the accounts that wait take turns, however many requests one of them sent', async () => {

        const places = createPlaces({ shares: { ...PLACES, model: { each: 1, accounts: 1 } } });

        const order: string[] = [];

        let leave = places.take(ANA, 'model');

        const waiting = [ANA, ANA, ANA, BEN, EVA, BEN].map(async (workspace, index) => {

            const next = await places.takeSoon(workspace as Workspace, 'model');

            order.push(workspace + ' ' + index);
            leave = next;
        });

        for (let turn = 0; turn < waiting.length; turn++) {

            leave();
            await Bun.sleep(0);
            expect(order).toHaveLength(turn + 1);
        }

        await Promise.all(waiting);
        expect(order).toEqual([ANA + ' 0', BEN + ' 3', EVA + ' 4', ANA + ' 1', BEN + ' 5', ANA + ' 2']);
        leave();
        expect(places.isFree(EVA, 'model')).toBe(true);
    });

    test('only some requests of an account may wait, and one that gave up makes room for another', async () => {

        const places = createPlaces({ maxWaiting: 2 });

        const leave = places.take(ANA, 'model');

        const controller = new AbortController();

        const first = places.takeSoon(ANA, 'model', controller.signal);

        const second = places.takeSoon(ANA, 'model');

        await expect(places.takeSoon(ANA, 'model')).rejects.toMatchObject({ ...REFUSED, message: expect.stringContaining('Try again') });

        controller.abort();
        await expect(first).rejects.toThrow();

        const third = places.takeSoon(ANA, 'model');

        leave();
        (await second)();
        (await third)();
        expect(places.isFree(ANA, 'model')).toBe(true);
    });

    test('the team waits for as long as it takes, with as many requests as it has', async () => {

        const places = createPlaces({ shares: placesWith(1e9), patienceMs: 1, maxWaiting: 1 });

        const each = placesWith(1e9).model.team!;

        let loading = 0,
            most = 0;

        async function load() {

            const leave = await places.takeSoon('team', 'model');

            most = Math.max(most, ++loading);
            // Longer than anybody else would wait.
            await Bun.sleep(5);
            loading--;
            leave();
        }

        await Promise.all(Array.from({ length: each * 4 }, load));
        expect(most).toBe(each);
        expect(each).toBe(3);

        const held = Array.from({ length: each }, () => places.take('team', 'model'));

        const controller = new AbortController();

        const waiting = places.takeSoon('team', 'model', controller.signal);

        // A page that is gone needs no place, and the team's own never count for an account.
        controller.abort();
        await expect(waiting).rejects.toThrow();
        places.take(ANA, 'model')();

        for (const leave of held) leave();
        expect(places.isFree('team', 'model')).toBe(true);
    });

    test('a place that is about to come free is waited for, but not for ever', async () => {

        const places = createPlaces({ patienceMs: 120 });

        const leave = places.take(ANA, 'simulation');

        setTimeout(leave, 30);

        const second = await places.takeSoon(ANA, 'simulation');

        await expect(places.takeSoon(ANA, 'simulation')).rejects.toMatchObject(REFUSED);
        second();

        const holding = places.take(ANA, 'simulation');

        const controller = new AbortController();

        const waiting = places.takeSoon(ANA, 'simulation', controller.signal);

        controller.abort();
        await expect(waiting).rejects.toThrow();
        holding();
        expect(places.isFree(ANA, 'simulation')).toBe(true);
    });

    test('an account has a number of runs a day and of requests a minute, the team has none', () => {

        const places = createPlaces({ runsPerDay: 2, requestsPerMinute: 3 });

        for (const workspace of [ANA, 'team'] as const) {

            for (let run = 0; run < 2; run++) {

                const leave = places.take(workspace, 'run');

                places.countRun(workspace);
                leave();
            }

            for (let request = 0; request < 3; request++) places.countRequest(workspace);
        }

        expect(refusalOf(() => places.take(ANA, 'run'))).toMatchObject({ ...REFUSED, message: expect.stringContaining('2 runs in the last 24 hours') });
        expect(refusalOf(() => places.countRequest(ANA))).toMatchObject(REFUSED);
        places.take(BEN, 'run')();
        places.take('team', 'run')();
        places.countRequest('team');
    });

    test('a closed account waits for its open requests, ends them and gets no new ones', async () => {

        const places = createPlaces({ closingMs: 100 });

        const leave = places.enter(ANA);

        let isEnded = false,
            isClosed = false;

        places.whenClosed(ANA, () => (isEnded = true));

        const closing = places.close(ANA).then(() => (isClosed = true));

        expect(isEnded).toBe(true);
        expect(refusalOf(() => places.enter(ANA))).toMatchObject({ code: 'UNAUTHORIZED' });
        await Bun.sleep(40);
        expect(isClosed).toBe(false);
        leave();
        await closing;

        places.enter(BEN)();
        await expect(places.close('team')).rejects.toThrow();

        places.enter(EVA);
        await expect(places.close(EVA)).rejects.toThrow('did not end');
    });
});

describe('the work of accounts', () => {

    let root: string;

    beforeEach(async () => {

        root = await mkdtemp(join(tmpdir(), 'places-'));
    });

    afterEach(() => rm(root, { recursive: true, force: true }));

    /** A server whose runs go on until they are cancelled or told to fail. */
    function server({ room, places }: { room?: RoomOptions; places?: Places } = {}) {

        const runs = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>();

        const provider: AgentProvider = {
            async *run({ sessionId, experimentId }) {

                const end = Promise.withResolvers<void>();

                runs.set(experimentId, end);
                yield { type: 'agent.message', message: 'Working', eventId: crypto.randomUUID(), timestamp: new Date().toISOString(), sessionId, experimentId };
                await end.promise;
            },
            async cancel() {

                for (const { resolve } of runs.values()) resolve();
            },
        };

        const context = { ...createContext(root, provider), db: createFakeDb().db, ...(places && { places }) };

        if (room) context.room = createRoom({ store: context.store }, room);

        const as = (workspace: Workspace) => appRouter.createCaller({ ...context, user: workspace === 'team' ? 'admin' : workspace, workspace } satisfies ServerContext);

        /** Sends a first message to a new project. */
        async function start(workspace: Workspace) {

            const caller = as(workspace);

            const { id: designId } = await caller.design.create({});

            const send = () => caller.agent.sendMessage({ designId, clientMessageId: crypto.randomUUID(), message: 'Design a lever' });

            return { caller, designId, send };
        }

        return { context, runs, as, start };
    }

    async function until(condition: () => boolean) {

        for (let attempt = 0; attempt < 300 && !condition(); attempt++) await Bun.sleep(10);
        expect(condition()).toBe(true);
    }

    test('accounts with a run leave a place to an admin, and one that finds none leaves nothing in the chat', async () => {

        const { context, start } = server();

        const accounts: Workspace[] = [ANA, ...Array.from({ length: PLACES.run.accounts - 1 }, () => `acct:${crypto.randomUUID()}` as const)];

        for (const account of accounts) await (await start(account)).send();

        const third = await start(EVA);

        await expect(third.send()).rejects.toMatchObject({ ...REFUSED, message: expect.stringContaining('Try again') });
        expect(await third.caller.chat.history({ designId: third.designId })).toEqual([]);

        expect((await (await start('team')).send()).sessionId).toBeString();
        expect(context.sessions!.isFull({})).toBe(true);
        await Promise.all([...accounts, 'admin'].map((user) => context.sessions!.stopOf(user)));
        expect(context.sessions!.isFull({})).toBe(false);
    });

    test('a run gives its place back when it fails, is stopped or could not start', async () => {

        const errors = console.error;

        console.error = () => undefined;

        try {

            const { context, runs, start } = server();

            const free = () => context.places.isFree(ANA, 'run');

            const { caller, send } = await start(ANA);

            const { experimentId } = await send();

            expect(free()).toBe(false);
            await until(() => runs.has(experimentId));
            runs.get(experimentId)!.reject(new Error('The provider broke'));
            await until(free);

            const { sessionId } = await send();

            expect(free()).toBe(false);
            await caller.agent.cancel({ experimentId, sessionId });
            await until(free);

            context.sessions!.sendMessage = () => Promise.reject(new Error('It could not start'));
            await expect(send()).rejects.toThrow();
            expect(free()).toBe(true);
        } finally {

            console.error = errors;
        }
    });

    test('a simulation and a stress test that fail give their places back', async () => {

        const { context, start } = server();

        const { caller, designId } = await start(ANA);

        const experimentId = crypto.randomUUID();

        await $$designs.reserveExperiment({ db: context.db, designId, experimentId });

        for (let attempt = 0; attempt < 2; attempt++) {

            await expect(caller.experiment.simulate({ experimentId, revision: crypto.randomUUID() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
            await expect(caller.stress.open({ experimentId, id: 'none' })).rejects.toThrow('no longer exists');
        }

        expect(context.places.isFree(ANA, 'simulation')).toBe(true);
        expect(context.places.isFree(ANA, 'stress')).toBe(true);
    });

    /** An account with an experiment that has no files, so that whatever finds a place ends at once. */
    async function empty({ context, as }: ReturnType<typeof server>, workspace: Workspace) {

        const caller = as(workspace);

        const { id: designId } = await caller.design.create({});

        const experimentId = crypto.randomUUID();

        await $$designs.reserveExperiment({ db: context.db, designId, experimentId });

        return { caller, designId, experimentId };
    }

    test('whoever asks for a whole model waits for a place, and accounts never hold up the team', async () => {

        const host = server({ places: createPlaces({ patienceMs: 1 }) });

        const id = crypto.randomUUID();

        const calls = {
            preview: ({ caller, experimentId }) => caller.experiment.preview({ experimentId }),
            replay: ({ caller, experimentId }) => caller.experiment.replay({ experimentId, iterationId: id }),
            setMaterial: ({ caller, experimentId }) => caller.experiment.setMaterial({ experimentId, partId: 'arm', material: 'steel' }),
            setEnvironment: ({ caller, experimentId }) => caller.experiment.setEnvironment({ experimentId, spec: { gravity: 'moon' } }),
            'stress.list': ({ caller, experimentId }) => caller.stress.list({ experimentId }),
            'stress.suggest': ({ caller, experimentId }) => caller.stress.suggest({ experimentId, partId: 'arm' }),
            draft: ({ caller, experimentId }) => caller.agent.preview({ experimentId, sessionId: id, revision: 1 }),
        } satisfies Record<string, (target: Awaited<ReturnType<typeof empty>>) => Promise<unknown>>;

        const codeOf = (work: Promise<unknown>) =>
            work.then(
                () => 'done',
                (error: { code?: string }) => error.code,
            );

        const ana = await empty(host, ANA);

        const team = await empty(host, 'team');

        const leave = host.context.places.take(ANA, 'model');

        for (const [name, call] of Object.entries(calls)) {

            expect([name, await codeOf(call(ana))]).toEqual([name, 'TOO_MANY_REQUESTS']);
            expect([name, await codeOf(call(team))]).not.toEqual([name, 'TOO_MANY_REQUESTS']);
        }

        leave();

        for (const [name, call] of Object.entries(calls)) expect([name, await codeOf(call(ana))]).not.toEqual([name, 'TOO_MANY_REQUESTS']);

        expect(host.context.places.isFree(ANA, 'model')).toBe(true);
    });

    test('only some requests of an account are answered at once, and open streams do not count', async () => {

        const host = server({ places: createPlaces({ patienceMs: 1 }) });

        const { places } = host.context;

        const { caller, experimentId } = await empty(host, ANA);

        const app = createApp(host.context, () => ({ user: ANA, workspace: ANA }));

        const controller = new AbortController();

        // An open page of the account.
        const streams = await Promise.all(
            Array.from({ length: PLACES.stream.each }, () =>
                app.request('/trpc/agent.events?input=' + encodeURIComponent(JSON.stringify({ experimentId })), { signal: controller.signal }),
            ),
        );

        expect(streams.map(({ status }) => status)).toEqual(streams.map(() => 200));

        const held = Array.from({ length: PLACES.request.each - 1 }, () => places.take(ANA, 'request'));

        await caller.design.list();
        held.push(places.take(ANA, 'request'));
        await expect(caller.design.list()).rejects.toMatchObject(REFUSED);
        await host.as('team').design.list();
        await host.as(BEN).design.list();

        for (const leave of held) leave();
        await caller.design.list();
        controller.abort();
        await Promise.all(streams.map((stream) => stream.text().catch(() => undefined)));
    });

    test('several tabs of the page load at once without a refusal', async () => {

        const host = server();

        const app = createApp(host.context, () => ({ user: ANA, workspace: ANA }));

        const { experimentId, designId } = await empty(host, ANA);

        const query = (path: string, input?: object) => app.request('/trpc/' + path + (input ? '?input=' + encodeURIComponent(JSON.stringify(input)) : ''));

        const start = () => [query('design.list'), query('agent.models'), ...Array.from({ length: MAX_DESIGNS }, () => query('experiment.preview', { experimentId }))];

        const project = () => [
            ...['design.list', 'agent.models'].map((path) => query(path)),
            ...['design.get', 'chat.history'].map((path) => query(path, { designId })),
            ...['preview', 'getIterations', 'getVersions', 'get', 'get', 'get'].map((path) => query('experiment.' + path, { experimentId })),
            query('experiment.replay', { experimentId, iterationId: designId }),
            query('stress.list', { experimentId }),
        ];

        const tabs = [...Array.from({ length: 2 }, start), ...Array.from({ length: 5 }, project)].flat();

        expect(tabs.length).toBeGreaterThan(PLACES.request.each * 5);
        expect(tabs.length).toBeLessThanOrEqual(PLACES.request.each + MAX_WAITING);
        expect((await Promise.all(tabs)).filter(({ status }) => status === 429)).toEqual([]);
    });

    test('a request that waits ends with its page', async () => {

        const host = server({ places: createPlaces({ maxWaiting: 1 }) });

        const { places } = host.context;

        const app = createApp(host.context, () => ({ user: ANA, workspace: ANA }));

        const { experimentId } = await empty(host, ANA);

        const leave = places.take(ANA, 'model');

        const controller = new AbortController();

        const takeSoon = spyOn(places, 'takeSoon');

        const waiting = app.request('/trpc/experiment.preview?input=' + encodeURIComponent(JSON.stringify({ experimentId })), { signal: controller.signal });

        await until(() => takeSoon.mock.calls.some(([, work]) => work === 'model'));
        controller.abort();
        await Promise.resolve(waiting).catch(() => undefined);

        // Only one may wait, so there would be no room if the other one still did.
        const next = places.takeSoon(ANA, 'model');

        leave();
        (await next)();
    });

    test('the engine hears which work is of the team', async () => {

        const host = server();

        const seen: unknown[] = [];

        const stop = () => Promise.reject(new Error('Enough'));

        const spies = [
            spyOn($$harness, 'simulate').mockImplementation(({ isTeam }) => (seen.push(isTeam), stop())),
            spyOn($$stressTest, 'run').mockImplementation((_, __, options) => (seen.push(options?.isTeam), stop())),
            spyOn($$stressTest, 'open').mockImplementation((_, __, options) => (seen.push(options?.isTeam), stop())),
        ];

        try {

            for (const workspace of [ANA, 'team'] as const) {

                const { caller, experimentId } = await empty(host, workspace);

                const test = { id: 'pull', name: 'Pull', partId: 'arm', requiredSafety: 2, holds: [{ id: 'wall', kind: 'fixed' as const, on: [{ x: 0, y: 0, z: 0 }] }], loads: [] };

                await expect(caller.experiment.simulate({ experimentId, revision: crypto.randomUUID() })).rejects.toThrow();
                await expect(caller.stress.run({ experimentId, test })).rejects.toThrow();
                await expect(caller.stress.open({ experimentId, id: 'pull' })).rejects.toThrow();
            }
        } finally {

            for (const spy of spies) spy.mockRestore();
        }

        expect(seen).toEqual([false, false, false, true, true, true]);
    });

    test('an account has one project, also when it asks for many at once, and the team as many as it wants', async () => {

        const { as } = server();

        const caller = as(ANA);

        const asked = await Promise.allSettled(Array.from({ length: 10 }, () => caller.design.create({})));

        expect(asked.filter(({ status }) => status === 'fulfilled')).toHaveLength(MAX_DESIGNS);
        expect(await caller.design.list()).toHaveLength(MAX_DESIGNS);

        for (const answer of asked) if (answer.status === 'rejected') expect(answer.reason).toMatchObject(ONE_PROJECT);

        for (let count = 0; count < 5; count++) await as('team').design.create({});
        expect(await as('team').design.list()).toHaveLength(5);
    });

    test('a deleted project comes back until its owner starts a new one', async () => {

        const { as } = server();

        const caller = as(ANA);

        const { id: designId } = await caller.design.create({});

        await caller.design.remove({ designId });
        await caller.design.restore({ designId });
        // Nothing is lost by asking for one too many.
        await expect(caller.design.create({})).rejects.toMatchObject(ONE_PROJECT);
        await caller.design.remove({ designId });
        expect(await caller.design.restore({ designId })).toMatchObject({ id: designId });

        await caller.design.remove({ designId });
        await caller.design.create({});
        await expect(caller.design.restore({ designId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    /** The experiments that have files here, removed ones too. */
    async function stored() {

        const kept = await readdir(root);

        const removed = kept.includes('.trash') ? await readdir(join(root, '.trash')) : [];

        return [...kept.filter((name) => name !== '.trash'), ...removed];
    }

    test('nothing piles up when an account deletes its project and starts over, again and again', async () => {

        const { context, as, start } = server();

        // Of somebody else, so it stays.
        const theirs = await start(BEN);

        await theirs.send();
        await context.sessions!.stopOf(BEN);
        await theirs.caller.design.remove({ designId: theirs.designId });

        for (let count = 0; count < 5; count++) {

            const { caller, designId, send } = await start(ANA);

            await send();
            await context.sessions!.stopOf(ANA);
            await caller.design.remove({ designId });
            // The last one waits for an undo, and that is all there is of this account.
            expect(await $$designs.allOf({ db: context.db, workspace: ANA })).toMatchObject([{ id: designId }]);
            expect(await stored()).toHaveLength(2);
            expect(await context.db.collection(MESSAGES_COLLECTION).countDocuments({ designId: { $ne: theirs.designId } })).toBe(2);
        }

        expect(await as(BEN).design.restore({ designId: theirs.designId })).toMatchObject({ id: theirs.designId });
    });

    test('a new project waits until the last one is deleted, so that nothing of it is left behind', async () => {

        const { context, start } = server();

        const { caller, designId, send } = await start(ANA);

        await send();
        await context.sessions!.stopOf(ANA);

        const { remove, erase } = $$experiment;

        const order: string[] = [];

        const spies = [
            spyOn($$experiment, 'remove').mockImplementation(async (target) => {

                order.push('delete');
                await Bun.sleep(20);

                const isRemoved = await remove(target);

                order.push('deleted');

                return isRemoved;
            }),
            spyOn($$experiment, 'erase').mockImplementation((target) => (order.push('erase'), erase(target))),
        ];

        try {

            const removing = caller.design.remove({ designId });

            await until(() => order.length > 0);
            await caller.design.create({});
            await removing;
        } finally {

            for (const spy of spies) spy.mockRestore();
        }

        expect(order).toEqual(['delete', 'deleted', 'erase']);
        expect(await stored()).toEqual([]);
    });

    test('a full project can still be opened and downloaded, and its owner can delete it and start over right away', async () => {

        const { context, as, start } = server();

        const { caller, designId, send } = await start(ANA);

        const { experimentId } = await send();

        await context.sessions!.stopOf(ANA);

        const target = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };

        const mesh = {
            vertices: [
                { x: 0, y: 0, z: 0 },
                { x: 0.01, y: 0, z: 0 },
                { x: 0, y: 0.01, z: 0 },
            ],
            triangles: [[0, 1, 2]],
        };

        const material = { name: 'Steel', density: 7850, friction: 0.6 };

        const model = {
            assembly: { name: 'Lever', groups: [{ name: 'Parts', components: [{ id: 'arm', name: 'Arm', material: 'Steel' }] }] },
            parts: [{ id: 'arm', name: 'Arm', material, motion: 'fixed', mesh, transform: target }],
            joints: [],
        };

        await writeFile(join(root, experimentId, 'preview.json'), JSON.stringify(model));
        await writeFile(join(root, experimentId, 'reviews'), Buffer.alloc(MAX_STORED_BYTES));

        // Somebody else signed in and is not held up by it.
        await (await start(BEN)).send();
        await context.sessions!.stopOf(BEN);

        await expect(send()).rejects.toMatchObject(FULL);
        await expect(caller.design.create({})).rejects.toMatchObject(ONE_PROJECT);

        expect(await caller.design.get({ designId })).toMatchObject({ id: designId });
        expect(await caller.experiment.get({ experimentId })).toMatchObject({ id: experimentId });
        expect(await caller.experiment.preview({ experimentId })).toMatchObject({ assembly: { name: 'Lever' } });
        // The refused message left nothing behind.
        expect(await caller.chat.history({ designId })).toMatchObject([{ role: 'user' }, { role: 'assistant' }]);

        const download = await exportResponse(new Request('http://localhost/export?format=stl&experimentId=' + experimentId), { ...context, workspace: ANA });

        expect(download.status).toBe(200);
        expect((await download.arrayBuffer()).byteLength).toBeGreaterThan(84);

        // It still comes back as long as nothing new began.
        await caller.design.remove({ designId });
        await caller.design.restore({ designId });
        await expect(send()).rejects.toMatchObject(FULL);

        await caller.design.remove({ designId });

        const next = await start(ANA);

        expect((await next.send()).sessionId).toBeString();
        await context.sessions!.stopOf(ANA);
        expect(await sizeOfExperiment(context, experimentId)).toBe(0);
        expect(await as(ANA).design.list()).toMatchObject([{ id: next.designId }]);
    });

    test('a run that fills its project gets no further attempt and says why, and one of the team goes on', async () => {

        let attempts = 0;

        // Every version that is tested fails and takes more than there is.
        const engine = spyOn($$harness, 'design').mockImplementation(async ({ root, experimentId }, { edit, progress }) => {

            for (let attempt = 0; attempt < 3; attempt++) {

                await edit(join(root, experimentId, 'workspace'), '', []);
                attempts++;
                await writeFile(join(root, experimentId, 'reviews'), Buffer.alloc(2000));
                progress('Failed', { id: crypto.randomUUID() } as unknown as Iteration);
            }

            return true;
        });

        const { context } = server({ room: { maxBytes: 1500 } });

        try {

            for (const [workspace, expected] of [
                [ANA, { attempts: 1, status: 'failed', reason: FULL.message.replace('25 MB', '0 MB') }],
                ['team', { attempts: 3, status: 'complete' }],
            ] as const) {

                attempts = 0;

                const sessions = createContext(root, { hostTools: true, async *run() {}, async cancel() {} }, { compile: () => Promise.reject(new Error('Nothing to build')) });

                const caller = appRouter.createCaller({ ...context, sessions: sessions.sessions, events: sessions.events, user: 'ana', workspace } satisfies ServerContext);

                const { id: designId } = await caller.design.create({});

                const { experimentId } = await caller.agent.sendMessage({
                    designId,
                    clientMessageId: crypto.randomUUID(),
                    message: 'Design a rover that travels 5 metres within 10 seconds.',
                });

                await until(() => !sessions.sessions!.isActive(experimentId));
                await Bun.sleep(20);

                const reply = (await caller.chat.history({ designId })).at(-1);

                expect({ attempts, status: reply?.status, reason: reply?.reason }).toMatchObject(expected);
            }
        } finally {

            engine.mockRestore();
        }
    });

    test('the team has no limit for what it stores', async () => {

        const { context, start } = server({ room: { maxBytes: 1 } });

        const { send } = await start('team');

        await send();
        await context.sessions!.stopOf('admin');
        await send();
        await context.sessions!.stopOf('admin');
    });

    test('accounts start nothing new while the disk is nearly full, and the team goes on', async () => {

        const total = 500e6;

        let free = minFreeBytes(total);

        const { context, as, start } = server({ room: { space: async () => ({ free, total }) } });

        const { send } = await start(ANA);

        free--;
        await expect(as(BEN).design.create({})).rejects.toMatchObject({ ...REFUSED, message: expect.stringContaining('disk space') });
        await expect(send()).rejects.toMatchObject({ message: expect.stringContaining('disk space') });
        await as('team').design.create({});
        free++;
        await send();
        await context.sessions!.stopOf(ANA);
    });

    test('whoever deletes a project gets its room on a full disk at once', async () => {

        const total = 500e6;

        const { context, start } = server({
            // Full as soon as anything is stored.
            room: { space: async () => ({ free: minFreeBytes(total) - (await stored()).length, total }) },
        });

        const { caller, designId, send } = await start(ANA);

        await send();
        await context.sessions!.stopOf(ANA);
        await expect(send()).rejects.toMatchObject({ message: expect.stringContaining('disk space') });
        await caller.design.remove({ designId });
        await caller.design.create({});
    });

    test('a small disk keeps a part free too', () => {

        expect(minFreeBytes(500e6)).toBe(75e6);
        expect(minFreeBytes(Infinity)).toBe(1024 ** 3);
    });

    test('too many requests and streams are refused with a sentence', async () => {

        const { context, as } = server({ places: createPlaces({ requestsPerMinute: 3 }) });

        const app = createApp(context, () => ({ user: ANA, workspace: ANA }));

        const list = () => app.request('/trpc/design.list');

        const { id: designId } = await as(ANA).design.create({});

        const experimentId = crypto.randomUUID();

        await $$designs.reserveExperiment({ db: context.db, designId, experimentId });

        const streams = Array.from({ length: PLACES.stream.each }, () => context.places.take(ANA, 'stream'));

        const watch = await app.request('/trpc/agent.events?input=' + encodeURIComponent(JSON.stringify({ experimentId })));

        // A stream always opens and then says why it ends.
        expect(await watch.text()).toContain('too many tabs');

        for (const leave of streams) leave();

        expect((await list()).status).toBe(200);
        expect((await list()).status).toBe(200);

        const refused = await list();

        expect(refused.status).toBe(429);
        expect(await refused.json()).toMatchObject({ error: { message: 'Too many requests. Wait a minute, then try again.', data: REFUSED } });
    });
});
