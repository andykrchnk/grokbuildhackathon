import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { MutationObserver, onlineManager, QueryClient, QueryObserver } from '@tanstack/react-query';

import type { TeamAgent } from '@repo/types';

import { personalSettings } from '../../../shared/lib/personal-settings.ts';

import { useTeamChoice } from './models.ts';
import { isCurrentTeam, latestTeam, teamQuery, teamSaving } from './saved-team.ts';

const builder: TeamAgent = { name: 'Builder', role: 'modeler', note: 'Aluminum', provider: 'grok-build', model: 'grok-4.7' };

const critic: TeamAgent = { name: 'Critic', role: 'reviewer' };

/** One browser and one account on the server. */
function open(t: TestContext, { saved, kept }: { saved?: TeamAgent[]; kept?: string } = {}) {

    const storage = new Map(kept === undefined ? [] : [[personalSettings.agents as string, kept]]);

    Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: {
            getItem: (key: string) => storage.get(key) ?? null,
            setItem: (key: string, value: string) => void storage.set(key, value),
            removeItem: (key: string) => void storage.delete(key),
        },
    });

    const account = { agents: saved, isBroken: false, refusesToSave: false, saves: 0, /** Runs before an answer goes out. */ before: () => Promise.resolve() };

    const answer = () => Response.json({ result: { data: account.agents ? { agents: account.agents } : {} } });

    const fetch = t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {

        const saving = path === '/trpc/team.save';

        if (!saving) assert.equal(path, '/trpc/team.get');

        if (account.isBroken || (saving && account.refusesToSave)) return new Response('Bad gateway', { status: 502 });

        if (saving) {

            account.agents = (JSON.parse(String(init.body)) as { agents: TeamAgent[] }).agents;
            account.saves++;
        }

        const response = answer();

        if (!saving) await account.before();

        return response;
    });

    const client = new QueryClient();

    t.after(() => {

        client.clear();
        Reflect.deleteProperty(globalThis, 'localStorage');
        useTeamChoice.setState({ team: false });
    });

    return { client, account, storage, fetch, save: (agents: TeamAgent[]) => new MutationObserver(client, teamSaving(client)).mutate(agents) };
}

test('the team comes from the account, whatever this browser kept', async (t) => {

    const { client, account, storage } = open(t, { saved: [builder], kept: JSON.stringify([critic]) });

    assert.deepEqual(await latestTeam(client), [builder]);
    assert.equal(account.saves, 0);
    // The old copy would only be in the way.
    assert.equal(storage.size, 0);
});

test('a team that an earlier version kept in this browser moves to the account once', async (t) => {

    const { client, account, storage } = open(t, { kept: JSON.stringify([builder, critic]) });

    assert.deepEqual(await latestTeam(client), [builder, critic]);
    assert.deepEqual(account.agents, [builder, critic]);
    assert.equal(storage.size, 0);

    await latestTeam(client);
    assert.equal(account.saves, 1);
});

test('nobody in the saved team is a decision too, so nothing moves over it', async (t) => {

    const { client, account } = open(t, { saved: [], kept: JSON.stringify([builder]) });

    assert.deepEqual(await latestTeam(client), []);
    assert.equal(account.saves, 0);
});

test('a team that cannot move yet works from this browser and stays in it', async (t) => {

    const { client, account, storage } = open(t, { kept: JSON.stringify([builder]) });

    account.refusesToSave = true;
    assert.deepEqual(await latestTeam(client), [builder]);
    assert.equal(storage.size, 1);

    account.refusesToSave = false;
    assert.deepEqual(await latestTeam(client), [builder]);
    assert.deepEqual(account.agents, [builder]);
    assert.equal(storage.size, 0);
});

test('anything in this browser that is no team counts as none', async (t) => {

    for (const kept of [undefined, '', '{', '"Builder"', '[{"name":"Builder","role":"lead"}]', JSON.stringify([builder, builder])]) {

        const { client, account } = open(t, { kept });

        assert.deepEqual(await latestTeam(client), []);
        assert.equal(account.saves, 0);
        t.mock.restoreAll();
    }
});

test('a run gets the team as it is now, also when another device just changed it', async (t) => {

    const { client, account } = open(t, { saved: [builder] });

    assert.deepEqual(await latestTeam(client), [builder]);
    account.agents = [critic];
    assert.deepEqual(await latestTeam(client), [critic]);
});

test('a team that cannot be loaded stops the run in words for the person, also without a network', async (t) => {

    const { client, account } = open(t, { saved: [builder] });

    account.isBroken = true;
    await assert.rejects(latestTeam(client), { message: 'Could not load your team. Try again.' });

    onlineManager.setOnline(false);
    t.after(() => onlineManager.setOnline(true));
    await assert.rejects(latestTeam(client), { message: 'Could not load your team. Try again.' });
});

test('saving keeps the team with the account and turns the team on', async (t) => {

    const { client, account, save } = open(t);

    await save([builder]);
    assert.deepEqual(account.agents, [builder]);
    assert.deepEqual(client.getQueryData(teamQuery.queryKey), [builder]);
    assert.equal(useTeamChoice.getState().team, true);

    useTeamChoice.setState({ team: false });
    await save([]);
    assert.deepEqual(account.agents, []);
    assert.deepEqual(client.getQueryData(teamQuery.queryKey), []);
    // Without anybody in it there is nothing new to see.
    assert.equal(useTeamChoice.getState().team, false);
});

test('a team that could not be saved is told, and the page still shows the old one', async (t) => {

    const { client, account, save } = open(t, { saved: [builder] });

    await latestTeam(client);
    account.isBroken = true;
    await assert.rejects(save([critic]), { message: 'Could not save your team. Try again.' });
    assert.deepEqual(client.getQueryData(teamQuery.queryKey), [builder]);
    assert.equal(useTeamChoice.getState().team, false);
});

test('an answer from before the saving does not bring the old team back', async (t) => {

    const { client, account, save } = open(t, { saved: [builder] });

    const late = Promise.withResolvers<void>();

    account.before = () => late.promise;

    const stop = new QueryObserver(client, teamQuery).subscribe(() => {});

    t.after(stop);
    await save([critic]);
    late.resolve();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(client.getQueryData(teamQuery.queryKey), [critic]);
});

test('a team from before somebody opened it to change it is not current until the server answers again', async (t) => {

    const { client, account } = open(t, { saved: [builder] });

    const watcher = new QueryObserver(client, { ...teamQuery, refetchOnMount: 'always' });

    const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(isCurrentTeam(watcher.getCurrentResult(), 0), false);
    await latestTeam(client);
    await settled();

    const openedAt = Date.now();

    account.agents = [critic];

    const stop = watcher.subscribe(() => {});

    t.after(stop);

    // It was read a moment ago, but another device may have saved since.
    assert.deepEqual(watcher.getCurrentResult().data, [builder]);
    assert.equal(isCurrentTeam(watcher.getCurrentResult(), openedAt), false);

    await settled();
    assert.deepEqual(watcher.getCurrentResult().data, [critic]);
    assert.equal(isCurrentTeam(watcher.getCurrentResult(), openedAt), true);

    // A later failure takes nothing away from whoever is typing.
    account.isBroken = true;
    await watcher.refetch();
    assert.equal(isCurrentTeam(watcher.getCurrentResult(), openedAt), true);
});
