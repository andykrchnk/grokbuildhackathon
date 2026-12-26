import { tmpdir } from 'node:os';

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { MAX_SPECIALISTS, type TeamAgent } from '@repo/types';

import { createApp, createContext, appRouter } from './index.ts';
import { $$savedTeams, TEAMS_COLLECTION } from './saved-teams.ts';
import { testBackends, type TestDatabase } from './test-db.ts';

import type { Identity } from './access.ts';

const ANA: Identity = { user: 'acct:3f1c9a52-7d0e-4c1b-9a63-5b1f0c2d4e6f', workspace: 'acct:3f1c9a52-7d0e-4c1b-9a63-5b1f0c2d4e6f' };

const agents: TeamAgent[] = [
    { name: 'Builder', role: 'modeler', note: 'Aluminum', provider: 'grok-build', model: 'grok-4.7' },
    { name: 'Critic', role: 'reviewer' },
];

for (const backend of testBackends()) {

    (backend.available ? describe : describe.skip)('saved teams on ' + backend.name, () => {

        let database: TestDatabase;

        beforeEach(async () => {

            database = await backend.open();
        });

        afterEach(() => database.close());

        const as = (identity?: Identity) => appRouter.createCaller({ ...createContext(tmpdir()), db: database.db, ...identity }).team;

        test('a team is there again for whoever saved it, and for nobody else', async () => {

            const team = as({ user: 'ana', workspace: 'team' });

            expect(await team.get()).toEqual({});
            expect(await team.save({ agents })).toEqual({ agents });
            expect(await team.get()).toEqual({ agents });

            // Two people of the team share their designs, but not this.
            expect(await as({ user: 'ben', workspace: 'team' }).get()).toEqual({});
            expect(await as(ANA).get()).toEqual({});
            expect(await as().get()).toEqual({});
        });

        test('saving replaces the whole team, and an empty one is not the same as none', async () => {

            await as(ANA).save({ agents });
            await as(ANA).save({ agents: [agents[1]!] });
            expect(await as(ANA).get()).toEqual({ agents: [agents[1]!] });

            await as(ANA).save({ agents: [] });
            expect(await as(ANA).get()).toEqual({ agents: [] });
            expect(await database.db.collection(TEAMS_COLLECTION).countDocuments({})).toBe(1);
        });

        test('without sign-in everybody has the same team', async () => {

            await as().save({ agents });
            expect(await as().get()).toEqual({ agents });
        });

        test('a team that could not run is refused and changes nothing', async () => {

            await as(ANA).save({ agents });

            for (const wrong of [
                [agents[1]!, agents[1]!],
                [{ ...agents[1]!, role: 'lead' }],
                [{ ...agents[1]!, name: ' ' }],
                [{ ...agents[1]!, admin: true }],
                Array.from({ length: MAX_SPECIALISTS + 1 }, (_, index) => ({ name: 'Builder ' + index, role: 'modeler' })),
            ])
                await expect(as(ANA).save({ agents: wrong as TeamAgent[] })).rejects.toMatchObject({ code: 'BAD_REQUEST' });

            expect(await as(ANA).get()).toEqual({ agents });
        });

        test('a team that another version of the app cannot read counts as none', async () => {

            await as(ANA).save({ agents });
            await database.db.collection<{ _id: string }>(TEAMS_COLLECTION).updateOne({ _id: ANA.user }, { $set: { agents: [{ name: 'Builder', role: 'painter' }] } });
            expect(await as(ANA).get()).toEqual({});

            await as(ANA).save({ agents });
            expect(await as(ANA).get()).toEqual({ agents });
        });

        test('erasing takes away the team of one person only', async () => {

            await as(ANA).save({ agents });
            await as().save({ agents });
            await $$savedTeams.erase({ db: database.db, user: ANA.user });
            expect(await as(ANA).get()).toEqual({});
            expect(await as().get()).toEqual({ agents });
        });

        test('the browser gets it as JSON, only when signed in', async () => {

            let identity: Identity | undefined = ANA;

            const app = createApp({ ...createContext(tmpdir()), db: database.db }, () => identity);

            const saved = await app.request('/trpc/team.save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agents }) });

            expect(saved.status).toBe(200);
            expect(await (await app.request('/trpc/team.get')).json()).toEqual({ result: { data: { agents } } });

            identity = undefined;
            expect((await app.request('/trpc/team.get')).status).toBe(401);
        });
    });
}

test('without a database there is nothing to save to', async () => {

    await expect(appRouter.createCaller(createContext(tmpdir())).team.get()).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
});
