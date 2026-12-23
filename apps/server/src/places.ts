import { setTimeout as delay } from 'node:timers/promises';

import { TRPCError } from '@trpc/server';

import { MAX_WAITING, PLACE_PATIENCE_MS, PLACES, REQUESTS_PER_MINUTE, RUNS_PER_DAY, type Shares } from './limits.ts';
import { createTally } from './tally.ts';

import type { Workspace } from './access.ts';

// Counts what everybody has going on. Whatever keeps the server busy takes a place first and gives it back
// when it ends, however it ends. The team keeps its own places, so that accounts anybody can create
// never take them.

export type Work = keyof typeof PLACES;

/** What a request can wait for. How long somebody else's run takes, nobody knows. */
export type Brief = Exclude<Work, 'run'>;

/** What somebody reads who finds no place: because of their own work, or because of the work of others. */
const REFUSALS: Record<Work, { own: string; others: string }> = {
    run: {
        own: 'You already have a run in progress. Wait for it to finish or stop it, then try again.',
        others: 'The assistant is working on other designs. Try again in a few minutes.',
    },
    simulation: {
        own: 'Another simulation of yours is still running. Try again in a moment.',
        others: 'Other simulations are still running. Try again in a moment.',
    },
    export: {
        own: 'Another download of yours is still being prepared. Try again in a moment.',
        others: 'Other downloads are still being prepared. Try again in a moment.',
    },
    stress: {
        own: 'Another stress test of yours is still running. Try again when it has finished.',
        others: 'Other stress tests are still running. Try again in a moment.',
    },
    enhance: {
        own: 'Another prompt of yours is still being enhanced. Try again in a moment.',
        others: 'Enhancing another prompt. Try again in a moment.',
    },
    suggest: {
        own: 'Next steps for another project of yours are still on their way. Try again in a moment.',
        others: 'The assistant is busy with other projects. Try again in a moment.',
    },
    complete: {
        own: 'Another draft of yours is still being completed. Try again in a moment.',
        others: 'The assistant is busy with other drafts. Try again in a moment.',
    },
    talk: {
        own: 'The team is still answering you. Try again in a moment.',
        others: 'The team is talking to others. Try again in a moment.',
    },
    model: {
        own: 'Another model of yours is still being loaded. Try again in a moment.',
        others: 'Other models are still being loaded. Try again in a moment.',
    },
    request: {
        own: 'Too many requests at once. Try again in a moment.',
        others: 'Too many people are here right now. Try again in a few minutes.',
    },
    stream: {
        own: 'TendonAI is open in too many tabs. Close a few of them, then reload this page.',
        others: 'Too many people are here right now. Try again in a few minutes.',
    },
    create: {
        own: 'Another project of yours is still being created or deleted. Try again in a moment.',
        others: 'Other projects are still being created or deleted. Try again in a moment.',
    },
};

// How long the work of a deleted account may take to end.
const CLOSING_MS = 120_000;

const tooMany = (message: string) => new TRPCError({ code: 'TOO_MANY_REQUESTS', message });

export interface PlacesOptions {
    shares?: Record<Work, Shares>;
    patienceMs?: number;
    maxWaiting?: number;
    runsPerDay?: number;
    requestsPerMinute?: number;
    closingMs?: number;
}

export type Places = ReturnType<typeof createPlaces>;

export function createPlaces({
    shares = PLACES,
    patienceMs = PLACE_PATIENCE_MS,
    maxWaiting = MAX_WAITING,
    runsPerDay = RUNS_PER_DAY,
    requestsPerMinute = REQUESTS_PER_MINUTE,
    closingMs = CLOSING_MS,
}: PlacesOptions = {}) {

    const taken = new Map<Work, Map<Workspace, number>>();

    /** Who waits for a place. The account whose turn is next comes first. */
    const queues = new Map<Work, Map<Workspace, (() => void)[]>>();

    const runs = createTally(24 * 60 * 60_000);

    const requests = createTally(60_000);

    /** Requests that are being answered. */
    const visits = new Map<Workspace, number>();

    const closed = new Set<Workspace>();

    /** What ends the open requests of an account. */
    const endings = new Map<Workspace, Set<() => void>>();

    /** Why there is no place, or undefined when there is one. */
    function refusal(workspace: Workspace, work: Work) {

        const { team = Infinity, each, accounts = Infinity } = shares[work];

        const { own, others } = REFUSALS[work];

        const holders = taken.get(work);

        const mine = holders?.get(workspace) ?? 0;

        if (workspace === 'team') return mine >= team ? others : undefined;

        if (mine >= each) return own;

        let total = 0;

        for (const [holder, count] of holders ?? []) if (holder !== 'team') total += count;

        return total >= accounts ? others : undefined;
    }

    const isFree = (workspace: Workspace, work: Work) => refusal(workspace, work) === undefined;

    /** Takes a place at once or refuses. Call what it returns when the work has ended; a second call does nothing. */
    function take(workspace: Workspace, work: Work): () => void {

        const reason = refusal(workspace, work);

        if (reason) throw tooMany(reason);

        if (work === 'run' && workspace !== 'team' && runs.count(workspace) >= runsPerDay)
            throw tooMany(`You have started ${runsPerDay} runs in the last 24 hours, which is the most this server allows. Try again tomorrow.`);

        const holders = taken.get(work) ?? new Map<Workspace, number>();

        taken.set(work, holders.set(workspace, (holders.get(workspace) ?? 0) + 1));

        let isHeld = true;

        return () => {

            if (!isHeld) return;
            isHeld = false;

            const left = (holders.get(workspace) ?? 1) - 1;

            if (left) holders.set(workspace, left);
            else holders.delete(workspace);
            callNext(work);
        };
    }

    /** Hands free places to those who wait. The accounts take turns, so many requests of one do not hold up the others. */
    function callNext(work: Work) {

        const queue = queues.get(work);

        for (const [workspace, own] of [...(queue ?? [])]) {

            if (!isFree(workspace, work)) continue;

            const [next, ...rest] = own;

            queue?.delete(workspace);

            if (rest.length) queue?.set(workspace, rest);
            next();
        }
    }

    /** Takes a place as soon as there is one. An account is refused after a while or when too many of its requests wait already, the team never is. */
    async function takeSoon(workspace: Workspace, work: Brief, signal?: AbortSignal) {

        signal?.throwIfAborted();

        const queue = queues.get(work) ?? new Map<Workspace, (() => void)[]>();

        queues.set(work, queue);

        const ahead = queue.get(workspace) ?? [];

        if (!ahead.length && isFree(workspace, work)) return take(workspace, work);

        const isTeam = workspace === 'team';

        if (!isTeam && ahead.length >= maxWaiting) throw tooMany(REFUSALS[work].own);

        const { promise, resolve, reject } = Promise.withResolvers<() => void>();

        const enter = () => resolve(take(workspace, work));

        function giveUp(reason: unknown) {

            const others = (queue.get(workspace) ?? []).filter((waiting) => waiting !== enter);

            if (others.length) queue.set(workspace, others);
            else queue.delete(workspace);
            reject(reason);
        }

        const cancel = () => giveUp(signal?.reason);

        const timer = isTeam ? undefined : setTimeout(() => giveUp(tooMany(refusal(workspace, work) ?? REFUSALS[work].own)), patienceMs);

        queue.set(workspace, [...ahead, enter]);
        signal?.addEventListener('abort', cancel, { once: true });

        try {

            return await promise;
        } finally {

            clearTimeout(timer);
            signal?.removeEventListener('abort', cancel);
        }
    }

    /** Notes that a run has started, for the number of a day. */
    function countRun(workspace: Workspace) {

        if (workspace !== 'team') runs.add(workspace);
    }

    /** Refuses the requests of an account that sends too many of them. */
    function countRequest(workspace: Workspace) {

        if (workspace === 'team') return;

        if (requests.count(workspace) >= requestsPerMinute) throw tooMany('Too many requests. Wait a minute, then try again.');
        requests.add(workspace);
    }

    /** Notes that a request is being answered, and refuses it when its account is closed. Call what it returns once nothing more happens. */
    function enter(workspace: Workspace): () => void {

        if (closed.has(workspace)) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Not signed in' });
        visits.set(workspace, (visits.get(workspace) ?? 0) + 1);

        return () => {

            const left = (visits.get(workspace) ?? 1) - 1;

            if (left) visits.set(workspace, left);
            else visits.delete(workspace);
        };
    }

    /** Calls `end` when the account is closed, until what it returns is called. */
    function whenClosed(workspace: Workspace, end: () => void): () => void {

        const own = endings.get(workspace) ?? new Set();

        endings.set(workspace, own.add(end));

        // It may have been closed a moment ago.
        if (closed.has(workspace)) end();

        return () => {

            own.delete(end);

            if (!own.size && endings.get(workspace) === own) endings.delete(workspace);
        };
    }

    /** Closes an account that is being deleted: refuses new requests, ends the open ones and waits until none is left. Can be repeated. */
    async function close(account: Workspace) {

        if (account === 'team') throw new Error('Only an account can be closed');

        closed.add(account);

        for (const end of [...(endings.get(account) ?? [])]) end();

        for (const until = Date.now() + closingMs; visits.has(account); await delay(20)) if (Date.now() > until) throw new Error('A request of the account did not end');
    }

    return { isFree, take, takeSoon, countRun, countRequest, enter, whenClosed, close };
}
