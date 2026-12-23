import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { CliId, ConnectionStatus, ProviderId } from '@repo/types';
import { AGENT_MODELS_KEY } from '@/shared/api/queries';
import { openedKey } from '@/shared/lib/personal-settings';

import { cancelSignIn, checkConnection, ConnectionError, fetchConnection, removeConnection, saveConnection, startSignIn } from '../api/connection';

import { connectionIdentity, gateFor, pollEvery } from './gate';
import { problemOf } from './problems';

const CONNECTION_KEY = ['connection'] as const;

/** The message of a failed request; anything unexpected gets plain words. */
export function describeFailure(error: unknown) {

    return error instanceof ConnectionError ? error.message : 'Something went wrong. Try again.';
}

/**
 * What the design agent runs on. Everybody who asks shares one answer. It is asked for often
 * only while a sign-in waits, and now and then while something is wrong.
 */
export function useConnection() {

    const client = useQueryClient();

    const query = useQuery({
        queryKey: CONNECTION_KEY,
        queryFn: fetchConnection,
        staleTime: 10_000,
        refetchOnWindowFocus: 'always',
        refetchInterval: ({ state }) => pollEvery({ status: state.data, failed: state.status === 'error' }),
        retry: 1,
    });

    const status = query.data;

    // The last status may be out of date by then, so the server is the only thing to report.
    const offline = query.isError;

    const problem = status && !offline ? problemOf(status) : undefined;

    const refresh = useCallback(() => client.invalidateQueries({ queryKey: CONNECTION_KEY }), [client]);

    const own = status?.source === 'own' ? status.provider : undefined;

    const model = status?.model;

    // The server remembers what the last run met, and for some seconds what a tool said. Only asking again shows that it is over.
    const recheck = useCallback(
        async (tool?: CliId) => {

            const input = tool ? { provider: tool } : own && { provider: own, model };

            // A failure needs no words of its own: the status that follows tells what is wrong.
            if (input) await checkConnection(input).catch(() => undefined);

            await refresh();
        },
        [own, model, refresh],
    );

    return {
        status,
        /** The server gives no usable answer, which says nothing about the provider. */
        offline,
        /** The reason, when it did answer but not with a status. */
        trouble: query.error instanceof ConnectionError && !query.error.unreachable ? query.error.message : undefined,
        problem,
        /** No run can start. A problem alone may be just a warning. */
        blocked: offline || status?.ready === false,
        /** Not one answer so far, and at least one try went wrong. */
        failed: status === undefined && query.failureCount > 0,
        checking: query.isFetching,
        refresh,
        /** The same after a new look at one command line tool, else at the user's own provider. Free of charge. */
        recheck,
    };
}

/** Shows a new status, or reads it again and waits for it. */
export function useStatusUpdate() {

    const client = useQueryClient();

    return useCallback(
        async (status?: ConnectionStatus) => {

            if (status) client.setQueryData(CONNECTION_KEY, status);
            else await client.invalidateQueries({ queryKey: CONNECTION_KEY });
        },
        [client],
    );
}

function readOpened(key: string) {

    try {

        return localStorage.getItem(key) !== null;
    } catch {

        return false;
    }
}

function saveOpened(key: string, opened: boolean) {

    try {

        if (opened) localStorage.setItem(key, '1');
        else localStorage.removeItem(key);
    } catch {

        // Private mode: the next visit waits for the first answer again.
    }
}

/**
 * Whether the app opens, waits or asks `person` for a provider. Mounted once: it also drops
 * what came from a provider that is no longer in use.
 */
export function useConnectionGate(person: string | undefined) {

    const { status, failed } = useConnection();

    const client = useQueryClient();

    const key = openedKey(person);

    const [before, setBefore] = useState(() => readOpened(key));

    const gate = gateFor(status, { failed, before });

    // Only an answer counts: without one the app may be open just because nobody can say.
    const opened = status && gate === 'open';

    if (opened && !before) setBefore(true);

    useEffect(() => {

        if (opened !== undefined) saveOpened(key, opened);
    }, [key, opened]);

    const identity = status && connectionIdentity(status);

    const last = useRef(identity);

    // Reset, not just read again: the old models must not stay on offer until the new ones are here.
    // Here instead of after saving, because the provider can also change in another tab or on the server.
    useEffect(() => {

        if (identity && last.current && identity !== last.current) void client.resetQueries({ queryKey: AGENT_MODELS_KEY });

        if (identity) last.current = identity;
    }, [client, identity]);

    return {
        gate,
        status,
        /** Goes on without an AI, where that is possible. */
        later: status?.place === 'server' ? () => setBefore(true) : undefined,
    };
}

/** Signing in to a command line tool: starts it, opens the page and ends it on request. */
export function useToolSignIn(provider: CliId | undefined) {

    const client = useQueryClient();

    const start = useMutation({
        mutationFn: async () => {

            if (!provider) throw new ConnectionError('Sign in to the tool in your terminal, then check again.');

            return { provider, url: (await startSignIn(provider)).url };
        },
        onSuccess: (signIn) => {

            // A blocked popup cannot be noticed here, so the link stays on the page as well.
            window.open(signIn.url, '_blank', 'noopener,noreferrer');
            client.setQueryData<ConnectionStatus>(CONNECTION_KEY, (status) => status && { ...status, signIn });
        },
        // It may have failed because the user is signed in already.
        onError: () => client.invalidateQueries({ queryKey: CONNECTION_KEY }),
    });

    const cancel = useMutation({
        mutationFn: cancelSignIn,
        onSuccess: (status) => client.setQueryData(CONNECTION_KEY, status),
        onError: () => client.invalidateQueries({ queryKey: CONNECTION_KEY }),
    });

    const error = start.error ?? cancel.error;

    return {
        start: () => {

            cancel.reset();
            start.mutate();
        },
        starting: start.isPending,
        cancel: () => {

            start.reset();
            cancel.mutate();
        },
        cancelling: cancel.isPending,
        failure: error ? describeFailure(error) : undefined,
    };
}

/** Uses a provider that needs no entry here: a command line tool or the demo. */
export function useConnect(onConnected?: () => void) {

    const update = useStatusUpdate();

    const save = useMutation({
        mutationFn: async (provider: ProviderId) => {

            const check = await saveConnection({ provider });

            // Before the button is free again, so the page never shows the old provider as the current one.
            if (check.ok) await update();

            return check;
        },
        onSuccess: (check) => {

            if (check.ok) onConnected?.();
        },
    });

    return {
        connect: save.mutate,
        connecting: save.isPending,
        reset: save.reset,
        problem: save.data && !save.data.ok ? save.data.problem : undefined,
        failure: save.error ? describeFailure(save.error) : undefined,
    };
}

/** Forgets the user's own provider and its key. */
export function useRemoveConnection() {

    const update = useStatusUpdate();

    return useMutation({
        mutationFn: async () => {

            const status = await removeConnection();

            await update(status);

            return status;
        },
    });
}
