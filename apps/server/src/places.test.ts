import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { AgentProvider } from '@repo/agent';

import { $$designs } from './designs.ts';
import { appRouter, createApp, createContext, type ServerContext } from './index.ts';
import { MAX_DESIGNS, MIN_FREE_BYTES, PLACES } from './limits.ts';
import { createPlaces, type Places, type Work } from './places.ts';
import { createRoom, type RoomOptions } from './room.ts';
import { createFakeDb } from './test-db.ts';

import type { Workspace } from './access.ts';

const ANA = 'acct:3f1c9a52-7d0e-4c1b-9a63-5b1f0c2d4e6f';

const BEN = 'acct:9a63c1b4-1111-4c1b-9a63-5b1f0c2d4e6f';

const EVA = 'acct:5b1f0c2d-2222-4c1b-9a63-5b1f0c2d4e6f';

const REFUSED = { code: 'TOO_MANY_REQUESTS' };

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

        const { run } = PLACES;

        expect(run.accounts).toBe(2);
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

    test('two accounts with a run leave a place to an admin, and one that finds none leaves nothing in the chat', async () => {

        const { context, start } = server();

        for (const account of [ANA, BEN] as const) await (await start(account)).send();

        const third = await start(EVA);

        await expect(third.send()).rejects.toMatchObject({ ...REFUSED, message: expect.stringContaining('Try again') });
        expect(await third.caller.chat.history({ designId: third.designId })).toEqual([]);

        const second = await start(ANA);

        await expect(second.send()).rejects.toMatchObject({ message: expect.stringContaining('already have a run') });

        expect((await (await start('team')).send()).sessionId).toBeString();
        expect(context.sessions!.isFull()).toBe(true);
        await Promise.all([ANA, BEN, 'admin'].map((user) => context.sessions!.stopOf(user)));
        expect(context.sessions!.isFull()).toBe(false);
    });

    test('a run gives its place back when it fails, is stopped or could not start', async () => {

        const errors = console.error;

        console.error = () => undefined;

        try {

            const { context, runs, start } = server();

            const free = () => context.places.isFree(ANA, 'run');

            const failing = await start(ANA);

            const { experimentId } = await failing.send();

            expect(free()).toBe(false);
            await until(() => runs.has(experimentId));
            runs.get(experimentId)!.reject(new Error('The provider broke'));
            await until(free);

            const stopped = await start(ANA);

            const session = await stopped.send();

            expect(free()).toBe(false);
            await stopped.caller.agent.cancel({ experimentId: session.experimentId, sessionId: session.sessionId });
            await until(free);

            const broken = await start(ANA);

            context.sessions!.sendMessage = () => Promise.reject(new Error('It could not start'));
            await expect(broken.send()).rejects.toThrow();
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

    test('an account can have a number of projects, also when it asks for many at once, and the team as many as it wants', async () => {

        const { as } = server();

        const caller = as(ANA);

        await Promise.allSettled(Array.from({ length: MAX_DESIGNS + 10 }, () => caller.design.create({})));

        while ((await caller.design.list()).length < MAX_DESIGNS) await caller.design.create({});

        await expect(caller.design.create({})).rejects.toMatchObject({ ...REFUSED, message: expect.stringContaining(`You have ${MAX_DESIGNS} projects`) });

        const [{ id: designId }] = await caller.design.list();

        await caller.design.remove({ designId });
        await caller.design.create({});
        // It would be one too many again.
        await expect(caller.design.restore({ designId })).rejects.toMatchObject(REFUSED);

        for (let count = 0; count <= MAX_DESIGNS; count++) await as('team').design.create({});
    });

    test('an account whose storage is full can go on after it deleted a project', async () => {

        const { context, start } = server({ room: { maxBytes: 1 } });

        const { caller, designId, send } = await start(ANA);

        await send();
        await context.sessions!.stopOf(ANA);

        await expect(caller.design.create({})).rejects.toMatchObject({ ...REFUSED, message: expect.stringContaining('Delete a project') });
        await expect(send()).rejects.toMatchObject(REFUSED);
        await (await start(BEN)).send();
        await (await start('team')).send();
        await context.sessions!.stopOf(BEN);

        await caller.design.remove({ designId });
        await caller.design.create({});
        // Its room was needed, so it is gone for good now.
        await expect(caller.design.restore({ designId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
        await context.sessions!.stopOf('admin');
    });

    test('accounts start nothing new while the disk is nearly full, and the team goes on', async () => {

        let freeBytes = MIN_FREE_BYTES;

        const { context, as, start } = server({ room: { freeBytes: async () => freeBytes } });

        const { caller, send } = await start(ANA);

        freeBytes--;
        await expect(caller.design.create({})).rejects.toMatchObject({ ...REFUSED, message: expect.stringContaining('disk space') });
        await expect(send()).rejects.toMatchObject({ message: expect.stringContaining('disk space') });
        await as('team').design.create({});
        freeBytes++;
        await send();
        await context.sessions!.stopOf(ANA);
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
