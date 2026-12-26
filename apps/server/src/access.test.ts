import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { $$experiment } from '@repo/harness';

import { $$designs } from './designs.ts';
import { appRouter, createApp, createContext, type ServerContext } from './index.ts';
import { testBackends, type TestDatabase } from './test-db.ts';

import type { Identity, Workspace } from './access.ts';

const ANA = 'acct:3f1c9a52-7d0e-4c1b-9a63-5b1f0c2d4e6f';

const BEN = 'acct:9a63c1b4-1111-4c1b-9a63-5b1f0c2d4e6f';

/** The only calls that need no design. A new one is added here on purpose, or it has to name what it works on. */
const NEED_NO_DESIGN = [
    'agent.enhancePrompt',
    'agent.models',
    'connection.cancelSignIn',
    'connection.check',
    'connection.finishSignIn',
    'connection.get',
    'connection.remove',
    'connection.save',
    'connection.signIn',
    'connection.useServer',
    'design.create',
    'design.list',
    'team.get',
    'team.save',
];

/** The router keeps every procedure under its full path. */
const procedures = appRouter._def.procedures as unknown as Record<string, { _def: { inputs: { shape?: object }[] } }>;

const paths = Object.keys(procedures);

function call(ctx: ServerContext, path: string, input?: unknown) {

    const caller = appRouter.createCaller(ctx) as unknown as Record<string, Record<string, (input?: unknown) => Promise<unknown>>>;

    const [area, name] = path.split('.');

    return caller[area][name](input);
}

/** How a call ends: its value, or its error as the browser sees it. */
const outcome = (ctx: ServerContext, path: string, input?: unknown) =>
    call(ctx, path, input).then(
        (value) => ({ open: true, value }),
        ({ code, message }: { code: string; message: string }) => ({ code, message }),
    );

/** Stands in for the parts of the server behind the router and notes every call that reaches one. */
function watch(ctx: ServerContext) {

    const reached: string[] = [];

    const part = (name: string) =>
        new Proxy(
            {},
            {
                get: (_, method) => () => {

                    reached.push(name + '.' + String(method));

                    return undefined;
                },
            },
        );

    const parts = { sessions: part('sessions'), assistant: part('assistant'), connections: part('connections') } as unknown as Pick<
        ServerContext,
        'sessions' | 'assistant' | 'connections'
    >;

    return {
        reached,
        ctx: {
            ...ctx,
            ...parts,
            async *events(experimentId: string) {

                reached.push('events of ' + experimentId);
            },
        } satisfies ServerContext,
    };
}

const brief = { task: { requirements: 'Secret' }, environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] }, objectives: [] };

for (const backend of testBackends()) {

    (backend.available ? describe : describe.skip)('workspaces on ' + backend.name, () => {

        let database: TestDatabase;

        let root: string;

        beforeEach(async () => {

            database = await backend.open();
            root = await mkdtemp(join(tmpdir(), 'access-test-'));
        });

        afterEach(async () => {

            await database.close();
            await rm(root, { recursive: true, force: true });
        });

        const as = (user: string, workspace: Workspace = 'team'): ServerContext => ({ ...createContext(root), db: database.db, user, workspace });

        async function design(workspace: Workspace) {

            const { id: designId } = await $$designs.create({ db: database.db, workspace, name: 'Rover' });

            const experimentId = crypto.randomUUID();

            await $$designs.reserveExperiment({ db: database.db, designId, experimentId });
            await $$experiment.create({ root, experimentId }, brief);

            return { designId, experimentId };
        }

        test('no call reaches a design of another workspace, however it is named', async () => {

            for (const [who, stranger, own, foreign] of [
                ['another account', as(BEN, BEN), await design(BEN), await design(ANA)],
                ['the team', as('ana'), await design('team'), await design(ANA)],
                ['an account that wants into the team', as(BEN, BEN), await design(BEN), await design('team')],
            ] as const) {

                const { ctx, reached } = watch(stranger);

                const unknown = { designId: crypto.randomUUID(), experimentId: crypto.randomUUID() };

                for (const path of paths) {

                    for (const only of [['designId'], ['experimentId'], ['designId', 'experimentId']] as const) {

                        const named = (target: typeof own) => Object.fromEntries(only.map((key) => [key, target[key]]));

                        const answer = await outcome(ctx, path, named(foreign));

                        expect([who, path, answer]).toMatchObject([who, path, { code: 'NOT_FOUND' }]);
                        // Nobody learns that a design of somebody else exists.
                        expect(await outcome(ctx, path, named(unknown))).toEqual(answer);
                    }

                    // One's own design opens no way to the other one.
                    for (const mixed of [
                        { ...own, designId: foreign.designId },
                        { ...own, experimentId: foreign.experimentId },
                    ])
                        expect([who, path, await outcome(ctx, path, mixed)]).toMatchObject([who, path, { code: 'NOT_FOUND' }]);
                }

                expect(reached).toEqual([]);
            }
        });

        test('a run is watched, stopped, previewed and added to only by its own workspace', async () => {

            const { designId, experimentId } = await design(ANA);

            const run = { experimentId, sessionId: 'session' };

            const calls = {
                'agent.events': run,
                'agent.cancel': run,
                'agent.preview': { ...run, revision: 1 },
                'agent.addToRun': { designId, additionId: 'addition', message: 'Longer' },
                'agent.talk': { designId, said: 'How is it going?', language: 'en-US' },
            };

            const attempt = async (user: string, workspace: Workspace) => {

                const { ctx, reached } = watch(as(user, workspace));

                for (const [path, input] of Object.entries(calls)) {

                    const answer = await call(ctx, path, input).catch(() => undefined);

                    // The events only flow once somebody reads them.
                    if (path === 'agent.events' && answer) for await (const _ of answer as AsyncIterable<unknown>);
                }

                return reached;
            };

            expect(await attempt(BEN, BEN)).toEqual([]);
            expect(await attempt('ana', 'team')).toEqual([]);
            expect(await attempt(ANA, ANA)).toEqual(['events of ' + experimentId, 'sessions.cancel', 'sessions.preview', 'sessions.add', 'assistant.talk']);
        });

        test('a call that names nothing is refused unless it needs no design', async () => {

            const { ctx } = watch(as(BEN, BEN));

            const answers = await Promise.all(paths.map(async (path) => [path, await outcome(ctx, path, {})] as const));

            const refused = { code: 'BAD_REQUEST', message: 'Expected a designId or an experimentId' };

            expect(
                answers
                    .filter(([, answer]) => !Bun.deepEquals(answer, refused))
                    .map(([path]) => path)
                    .sort(),
            ).toEqual(NEED_NO_DESIGN);
        });

        test('IDs that are not plain text never become a search', async () => {

            const { ctx, reached } = watch(as(BEN, BEN));

            await design(ANA);

            for (const bad of [{ designId: { $ne: null } }, { experimentId: { $exists: true } }, { experimentId: ['x'] }, { designId: null }, { experimentId: '../x' }, 'text'])
                for (const path of paths) expect([path, await outcome(ctx, path, bad)]).toMatchObject([path, { code: 'BAD_REQUEST' }]);

            expect(reached).toEqual([]);
        });

        test('each workspace lists its own designs, and its people share them', async () => {

            const [ana, ben, team, colleague] = [as(ANA, ANA), as(BEN, BEN), as('ana'), as('ben')].map((ctx) => appRouter.createCaller(ctx));

            const mine = await ana.design.create({ name: 'Mine' });

            const shared = await team.design.create({ name: 'Shared' });

            expect(await ana.design.list()).toEqual([mine]);
            expect(await ben.design.list()).toEqual([]);
            expect(await team.design.list()).toEqual([shared]);
            expect(await colleague.design.get({ designId: shared.id })).toEqual(shared);
        });

        test('a removed design comes back only for its own workspace', async () => {

            const [ana, ben, team] = [as(ANA, ANA), as(BEN, BEN), as('ana')].map((ctx) => appRouter.createCaller(ctx));

            const { designId, experimentId } = await design(ANA);

            await ana.design.remove({ designId });

            for (const stranger of [ben, team]) {

                await expect(stranger.design.restore({ designId })).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'Design not found' });
                await expect(stranger.experiment.get({ experimentId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
            }

            expect((await ana.design.restore({ designId })).id).toBe(designId);
            expect((await ana.experiment.get({ experimentId })).task.requirements).toBe('Secret');
        });

        test('an experiment that no design knows is the one of the team', async () => {

            await $$experiment.create({ root, experimentId: 'pendulum' }, brief);

            expect((await appRouter.createCaller(as('ana')).experiment.get({ experimentId: 'pendulum' })).id).toBe('pendulum');
            await expect(appRouter.createCaller(as(ANA, ANA)).experiment.get({ experimentId: 'pendulum' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
        });

        test('over HTTP a request without a session is nobody, not the team', async () => {

            const { designId, experimentId } = await design('team');

            const context = { ...createContext(root), db: database.db };

            const ask = (path: string, identity?: Identity) => createApp(context, () => identity).request('/trpc/' + path);

            const target = (input: object) => '?input=' + encodeURIComponent(JSON.stringify(input));

            expect((await ask('design.list')).status).toBe(401);
            expect((await ask('design.get' + target({ designId }))).status).toBe(401);
            expect((await ask('design.get' + target({ designId }), { user: BEN, workspace: BEN })).status).toBe(404);
            expect((await ask('design.get' + target({ designId }), { user: 'ana', workspace: 'team' })).status).toBe(200);

            // A stream answers with 200 before it says anything, so here the refusal is its first and last event.
            const stream = await ask('agent.events' + target({ experimentId }), { user: BEN, workspace: BEN });

            expect(await stream.text()).toContain('NOT_FOUND');

            // Without sign-in, on somebody's own computer, everything is the team's.
            expect((await createApp(context).request('/trpc/design.get' + target({ designId }))).status).toBe(200);
        });
    });
}

test('every way to name something is known', () => {

    const names = Object.values(procedures).flatMap(({ _def }) => _def.inputs.flatMap(({ shape }) => Object.keys(shape ?? {}).filter((key) => /^id$|Id$/.test(key))));

    // Only the first two lead to somebody's work, and both are checked. The rest is looked up inside them.
    expect(new Set(names)).toEqual(new Set(['designId', 'experimentId', 'additionId', 'artifactId', 'clientMessageId', 'id', 'iterationId', 'partId', 'sessionId']));
});
