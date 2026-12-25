import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ConnectionStatus, ProviderId } from '@repo/types';

import { closeProviderDialog, finishProviderDialog, goesOnWith, openProviderDialog, rememberSignIn, useProviderDialog } from './dialog.ts';

const { getState } = useProviderDialog;

function openForTeam() {

    const told: ProviderId[] = [];

    openProviderDialog(undefined, { team: true, onConnected: (provider) => told.push(provider) });

    return { told, visit: getState().visit };
}

test('a window for a team tells once what was connected, and is closed by then', () => {

    const seen: boolean[] = [];

    openProviderDialog(undefined, { team: true, onConnected: () => seen.push(getState().open) });

    const { visit } = getState();

    finishProviderDialog('claude-code', visit);
    finishProviderDialog('claude-code', visit);
    assert.deepEqual(seen, [false]);
});

test('whoever closed the window gets nothing, also when the connection is ready later', () => {

    const { told, visit } = openForTeam();

    closeProviderDialog();
    // It must not turn into the other window while it fades out.
    assert.equal(getState().team, true);
    finishProviderDialog('openai', visit);
    assert.deepEqual(told, []);

    const next = openForTeam();

    // The late answer belongs to the window before, not to the agent this one is for.
    finishProviderDialog('openai', visit);
    assert.deepEqual([next.told, getState().open], [[], true]);
});

test('the window for the provider in use is not one for a team', () => {

    openForTeam();
    openProviderDialog('openai');
    assert.deepEqual([getState().team, getState().onConnected, getState().provider], [undefined, undefined, 'openai']);
});

test('a sign-in goes on for what it was started for', () => {

    const options = (['claude-code', 'codex', 'anthropic'] as const).map((id) => ({ id, name: id, detail: '', needs: 'sign-in' as const, available: true, teams: id !== 'codex' }));

    const status = (provider: ProviderId | undefined, ready = true): Pick<ConnectionStatus, 'provider' | 'ready' | 'options'> => ({ provider, ready, options });

    // After a reload nobody knows. What works stays in use, and what does not is replaced.
    assert.deepEqual(goesOnWith('claude-code', status('anthropic')), { team: true });
    assert.deepEqual(goesOnWith('claude-code', status('anthropic', false)), {});

    rememberSignIn('claude-code', true);
    openProviderDialog();
    closeProviderDialog();
    assert.deepEqual(goesOnWith('claude-code', status('anthropic', false)), { team: true });

    rememberSignIn('claude-code', false);
    assert.deepEqual(goesOnWith('claude-code', status('anthropic')), {});

    // Nothing is beside these: the one in use, the first one, and one that joins no team.
    rememberSignIn('claude-code', true);
    assert.deepEqual(goesOnWith('claude-code', status('claude-code')), {});
    assert.deepEqual(goesOnWith('claude-code', status(undefined)), {});
    assert.deepEqual(goesOnWith('codex', status('anthropic')), {});
});
