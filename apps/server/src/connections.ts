import { TRPCError } from '@trpc/server';

import { $$grok, type AgentError, type AgentProvider, type CliSetup, type CliSignIn } from '@repo/agent';
import {
    ModelIdZod,
    type AgentProblem,
    type AgentProblemCode,
    type CliId,
    type ConnectionCheck,
    type ConnectionInput,
    type ConnectionStatus,
    type ProviderId,
    type ProviderOption,
} from '@repo/types';

import { isCli, isOwnTool, type OwnToolId } from './cli-tools.ts';
import { createChecker, Refusal, type CheckOptions } from './connection-check.ts';
import { NOT_CONNECTED, notOfferedAnyMore, problem, sentence } from './connection-problems.ts';
import { brokenProvider, watchProvider } from './connection-watch.ts';
import { reasonOf, traceFiles, traceGrok, type GrokSetup } from './grok-host.ts';
import { CHECKS_PER_MINUTE, MAX_GROK_SIGN_INS } from './limits.ts';
import { optionOf, optionsFor } from './provider-options.ts';

import type { ConnectionRecord, ConnectionStore } from './connection-store.ts';
import type { ToolState } from './own-tools.ts';

// The one owner of what the design agent of a user runs on: their own provider, the one the
// server brings for those who may use it, or none yet. Keys come in here and leave only towards their
// provider; the browser gets the last four characters.

/** The provider the server's operator set up. It costs the operator money, so not everybody may use it. */
export interface ServerProvider {
    id: ProviderId;
    provider: AgentProvider;
    model?: string;
    /** The Grok Build CLI it uses with a sign-in; absent for everything else. */
    setup?: GrokSetup;
    /** What keeps it from working right now, as far as that can be told without a request. */
    problem?(): Promise<AgentProblem | undefined>;
}

export interface ConnectionsOptions extends Omit<CheckOptions, 'offeredTo'> {
    store: ConnectionStore;
    server?: ServerProvider;
    /**
     * Whether somebody without a provider of their own runs on `server`. Those who may not never hear of it, and
     * the limits for accounts that anybody can create hold for them. Left out: everybody but such accounts may.
     */
    mayUseServer?: (owner: string) => boolean;
    /** Nobody signs in to this server, so nothing on it can belong to one user. */
    locked?: boolean;
    limits?: Partial<typeof LIMITS>;
}

// The web app waits 45 s for a check, 120 s for a save and 15 s for the status.
const LIMITS = {
    checkMs: 40_000,
    probeMs: 70_000,
    checksAtOnce: 2,
    checksPerMinute: 12,
    accountChecksPerMinute: CHECKS_PER_MINUTE,
    signInsAtOnce: MAX_GROK_SIGN_INS,
    /** How long a used-up limit or a lost connection stays in the status when nothing runs. */
    passingMs: 15 * 60_000,
    /** How long the status waits for a provider that could not be reached, and how often it asks. */
    lookMs: 5000,
    lookAgainMs: 5000,
    /** How long the status waits for a tool that has not said yet how it stands. */
    toolMs: 4000,
};

/** The page asks every other second whether a sign-in is done, and the tools beside it did not change. */
const SIGN_IN_MS = 30_000;

/** What a user is filed under while nobody signs in. No user name can look like it. */
const EVERYBODY = '*';

const LOCKED = 'Nobody signs in to this server, so everybody shares the AI provider its operator set up.';

// These say something about the account or the setup. The others concern a single request.
const REMEMBERED: ReadonlySet<AgentProblemCode> = new Set([
    'cli_missing',
    'cli_broken',
    'cli_outdated',
    'not_signed_in',
    'key_refused',
    'no_credit',
    'rate_limited',
    'model_unavailable',
    'tools_unsupported',
    'unreachable',
    'not_allowed',
]);

/** Limits and lost connections pass by themselves, and credit is added elsewhere. */
const PASSING: ReadonlySet<AgentProblemCode> = new Set(['rate_limited', 'unreachable', 'no_credit']);

/** What a free check rules out when it passes. Credit and limits only show in a request that costs something. */
const CHECKED: ReadonlySet<AgentProblemCode> = new Set(['cli_missing', 'cli_broken', 'not_signed_in', 'key_refused', 'model_unavailable', 'unreachable']);

/** What the last request met. */
interface Failure {
    problem: AgentProblem;
    at: number;
    from: 'run' | 'ask';
    /** The tool it was met with, as soon as that has said how it stands. */
    trace?: string;
}

interface UserState {
    /** The provider handed out last, until the connection behind it changes. */
    current?: { identity: string; provider: AgentProvider };
    failure?: Failure;
    /** When the status last asked a provider that could not be reached. */
    looked?: number;
    /** Runs of the user's own Grok Build that still work. */
    grokRuns: number;
    /** A forgotten sign-in can still be on the disk, because such a run stores it again or it could not be deleted. */
    leftover?: boolean;
    starting?: Promise<{ url: string }>;
    signIn?: { url: string; cancel(): void };
    signInProblem?: AgentProblem;
    /** Counts the cancelled sign-ins, so one that only then gets its page is ended too. */
    cancelled: number;
    /** One for each sign-in program that still runs, also when it was cancelled a moment ago. */
    programs: Set<Promise<void>>;
    /** The last record on its way to the store. */
    writing?: Promise<void>;
    checking: number;
    checked: number[];
    /** Counts the changes, so a slow save cannot undo what the user did after it. */
    changes: number;
}

/** Settles like `work`, but never later than the signal. */
async function within<T>(signal: AbortSignal, work: Promise<T>) {

    const { promise, reject } = Promise.withResolvers<never>();

    const stop = () => reject(signal.reason);

    signal.addEventListener('abort', stop, { once: true });

    if (signal.aborted) stop();

    try {

        return await Promise.race([work, promise]);
    } finally {

        signal.removeEventListener('abort', stop);
    }
}

const limit = (ms: number, signal?: AbortSignal) => AbortSignal.any([AbortSignal.timeout(ms), ...(signal ? [signal] : [])]);

export type Connections = ReturnType<typeof createConnections>;

export function createConnections({ store, server: shared, mayUseServer = (owner) => !owner.startsWith('acct:'), locked = false, limits, ...options }: ConnectionsOptions) {

    const { place, grok, tools, demo } = options;

    const { checkMs, probeMs, checksAtOnce, checksPerMinute, accountChecksPerMinute, signInsAtOnce, passingMs, lookMs, lookAgainMs, toolMs } = { ...LIMITS, ...limits };

    const offeredTo = (owner: string) => optionsFor({ place, demo: demo !== undefined, tools: tools?.offeredTo(owner) ?? [] });

    const checker = createChecker({ ...options, offeredTo });

    const states = new Map<string, UserState>();

    /** Users who are gone for good. A request that was on its way must not connect anything for them. */
    const erased = new Set<string>();

    /** The provider of the server, for those who may use it. Asked for each time, because a role can change at any moment. */
    const serverFor = (owner: string) => (mayUseServer(owner) ? shared : undefined);

    const ownerOf = (user: string | undefined) => user ?? EVERYBODY;

    function stateOf(owner: string) {

        let state = states.get(owner);

        if (!state) {

            state = { grokRuns: 0, cancelled: 0, programs: new Set(), checking: 0, checked: [], changes: 0 };
            states.set(owner, state);
        }

        return state;
    }

    /** The user's own connection. One that is not offered here any more counts as none. */
    async function load(owner: string) {

        if (locked || erased.has(owner)) return undefined;

        const record = await store.load(owner);

        return record && offeredTo(owner).some((option) => option.id === record.provider) ? record : undefined;
    }

    /** Why the choice of a user counts as none, when it was a tool that is switched off now or belongs to somebody else. */
    async function lostTool(owner: string) {

        const id = locked ? undefined : (await store.load(owner))?.provider;

        return id && isOwnTool(id) && !tools?.offeredTo(owner).includes(id) ? notOfferedAnyMore(optionOf(id), serverFor(owner) !== undefined) : undefined;
    }

    function allow(owner: string) {

        if (locked) throw new TRPCError({ code: 'FORBIDDEN', message: LOCKED });

        if (erased.has(owner)) throw new TRPCError({ code: 'FORBIDDEN', message: 'This account was deleted.' });
    }

    /** Whether the Grok folder of a user is needed right now. */
    const isBusy = ({ grokRuns, starting, signIn }: UserState) => grokRuns > 0 || starting !== undefined || signIn !== undefined;

    /** Deletes the sign-in of a user from the disk. What fails now, and what a run stores after it, is deleted later. */
    async function forgetGrok(owner: string, state: UserState) {

        state.leftover = true;
        await grok.forget(owner, { forever: erased.has(owner) });

        if (!state.grokRuns) state.leftover = false;
    }

    /** Counts a run of the user's own Grok Build. Until it ends, the CLI can store its sign-in, also after the user removed it, and it keeps the conversation. */
    function holdGrok(owner: string, state: UserState) {

        state.grokRuns++;

        return async () => {

            state.grokRuns--;

            if (state.grokRuns) return;

            const cleaning = state.leftover ? forgetGrok(owner, state) : grok.forgetChats?.(owner, () => state.grokRuns > 0);

            // The answer of the run is there already, so nothing that fails here may take it away. `tidy` tries again.
            await cleaning?.catch((error: unknown) => console.error('Could not clean a Grok Build folder after a run', reasonOf(error)));
        };
    }

    interface Source {
        identity: string;
        owner: string;
        id: ProviderId;
        key?: string;
        setup?: CliSetup;
        hold?: () => () => Promise<void>;
        make: () => AgentProvider;
    }

    /** What a failed request says about the account, for the status. */
    function remember(error: AgentError, { id, key, setup }: Source) {

        const reason = checker.describe(error, { id, key, setup });

        // No free check can see new credit, so the user has to know what does. The limit of a tool only has to be waited for.
        return reason.code === 'no_credit' && !isCli(id) ? { ...reason, hint: 'Your next request shows whether it worked.' } : reason;
    }

    /** Changes when a tool is replaced or somebody signs in again. The files of a sign-in are looked at for Grok Build only; the others are asked, and `answer` is what they said. */
    async function traceTool(setup: CliSetup, answer?: ToolState) {

        return answer ? (await traceFiles([setup.executable])) + (answer.problem?.code ?? '') : traceGrok(setup);
    }

    /** The provider in use, made anew only when what is behind it changed. */
    function use(state: UserState, source: Source) {

        const { identity, owner, id, key, setup, hold, make } = source;

        if (state.current?.identity === identity) return state.current.provider;

        const isCurrent = () => state.current?.provider === watched;

        // A tool can take its time to say how it stands, and nobody waits for that.
        const trace = async (failure: Failure, tool: CliSetup) => {

            failure.trace = await traceTool(tool, isOwnTool(id) ? await tools?.look(owner, id) : undefined);
        };

        const watched = watchProvider(make(), {
            key,
            hold,
            failed(error, from) {

                if (!error.code || !REMEMBERED.has(error.code)) return;

                if (isOwnTool(id)) tools?.doubt(id);

                if (!isCurrent()) return;

                const failure: Failure = { problem: remember(error, source), at: Date.now(), from };

                state.failure = failure;

                if (setup) void trace(failure, setup);
            },
            worked(from) {

                // Short texts can use another model, so they say nothing about the limits of a run.
                if (isCurrent() && (from === 'run' || state.failure?.from === 'ask')) state.failure = undefined;
            },
        });

        // What the last one met says nothing about this one.
        state.failure = undefined;
        state.current = { identity, provider: watched };

        return watched;
    }

    /**
     * The provider of the user who asks; undefined while they have none. The same object until
     * the connection changes, so a run and what helps it share one, and a run that already
     * works keeps the old one.
     */
    async function provider(user?: string): Promise<AgentProvider | undefined> {

        const owner = ownerOf(user);

        const state = stateOf(owner);

        const record = await load(owner);

        if (!record) {

            const server = serverFor(owner);

            return server && use(state, { identity: 'server', owner, id: server.id, setup: server.setup, make: () => server.provider });
        }

        try {

            const setup = isCli(record.provider) ? await checker.findTool(owner, record.provider) : undefined;

            return use(state, {
                // The environment stays the same as long as the server runs, and is nothing to keep in a text.
                identity: JSON.stringify([record, { ...setup, env: undefined }]),
                owner,
                id: record.provider,
                key: record.apiKey,
                setup,
                hold: record.provider === 'grok-build' ? () => holdGrok(owner, state) : undefined,
                make: () => checker.create(record, setup),
            });
        } catch (error) {

            return brokenProvider(checker.describe(error, { id: record.provider, key: record.apiKey }), record.models);
        }
    }

    // Each check asks a provider something, and each sign-in starts a program.
    function count(owner: string, state: UserState) {

        const now = Date.now();

        const perMinute = mayUseServer(owner) ? checksPerMinute : accountChecksPerMinute;

        state.checked = state.checked.filter((time) => now - time < 60_000);

        if (state.checking >= checksAtOnce || state.checked.length >= perMinute)
            throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'Too many checks. Wait a minute, then try again.' });
        state.checked.push(now);
    }

    /** Runs a check within the limits of one user and puts what went wrong into words. */
    async function checked(owner: string, input: ConnectionInput, work: (stored: ConnectionRecord | undefined) => Promise<ConnectionCheck>): Promise<ConnectionCheck> {

        const state = stateOf(owner);

        allow(owner);
        count(owner, state);
        state.checking++;

        try {

            const stored = await load(owner);

            return await work(stored).catch((error: unknown): ConnectionCheck => ({
                ok: false,
                problem: checker.describe(error, { id: input.provider, key: input.apiKey ?? stored?.apiKey }),
            }));
        } finally {

            state.checking--;
        }
    }

    /** Finds out what an entry can use. When it is the connection in use, what a request met before is over. */
    async function examine(owner: string, input: ConnectionInput, stored: ConnectionRecord | undefined, signal: AbortSignal) {

        const state = stateOf(owner);

        const { failure } = state;

        const examined = await within(signal, checker.examine(owner, input, stored, signal));

        const isInUse = stored && (['provider', 'apiKey', 'baseUrl', 'model'] as const).every((field) => examined.record[field] === stored[field]);

        if (isInUse && failure && CHECKED.has(failure.problem.code) && state.failure === failure) state.failure = undefined;

        return examined;
    }

    /** Lists the models an entry can use. Stores nothing. */
    async function check(user: string | undefined, input: ConnectionInput, signal?: AbortSignal): Promise<ConnectionCheck> {

        const owner = ownerOf(user);

        return checked(owner, input, async (stored) => {

            const { record, models } = await examine(owner, input, stored, limit(checkMs, signal));

            return { ok: true, models, model: record.model };
        });
    }

    /** Checks an entry, proves it with one tiny request and then uses it from the next run on. */
    async function save(user: string | undefined, input: ConnectionInput, signal?: AbortSignal): Promise<ConnectionCheck> {

        const owner = ownerOf(user);

        const state = stateOf(owner);

        return checked(owner, input, async (stored) => {

            const change = ++state.changes;

            const time = limit(checkMs, signal);

            const { record, models, setup } = await within(time, checker.examine(owner, input, stored, time));

            if (record.provider === 'custom' && !record.model)
                throw new Refusal(problem('model_unavailable', 'This server lists no model. Load one there, or enter its name.', { title: 'Choose a model' }));

            const proof = limit(probeMs, signal);

            await within(proof, Promise.resolve(checker.create(record, setup).probe?.(proof)));

            if (state.changes !== change)
                throw new Refusal(
                    problem('not_allowed', 'Your connection was changed in the meantime. Try again if you still want this one.', { title: 'Something else was faster' }),
                );

            const writing = store.save(owner, record);

            state.writing = writing.catch(() => {});
            await writing.catch((error: unknown) => {

                console.error('Could not store a provider connection', error instanceof Error ? error.name : 'unknown error');
                throw new Refusal(
                    problem('provider_failed', 'The provider works, but the server could not store the connection. Try again.', { title: 'The connection was not saved' }),
                );
            });
            // A run may still work with the old provider. What it meets says nothing about the new one.
            state.current = undefined;
            state.failure = undefined;
            state.signInProblem = undefined;

            if (record.provider === 'grok-build') state.leftover = false;

            return { ok: true, models, model: record.model };
        });
    }

    /** Takes the provider and the key away. Everything that can fail on the disk comes after it. */
    async function disconnect(owner: string, state: UserState) {

        state.changes++;
        endSignIn(state);
        // The store could otherwise carry out the removal first and keep the record.
        await state.writing;
        await store.remove(owner);
        state.current = undefined;
        state.failure = undefined;
    }

    /** Forgets the user's own provider, key and sign-in. What the server brings works again, for those who may use it. */
    async function remove(user: string | undefined) {

        const owner = ownerOf(user);

        const state = stateOf(owner);

        allow(owner);
        await disconnect(owner, state);
        await forgetGrok(owner, state).catch((error: unknown) => {

            console.error('Could not forget a sign-in', reasonOf(error));
            throw new TRPCError({
                code: 'INTERNAL_SERVER_ERROR',
                message: 'Your provider is disconnected, but the server could not delete your Grok Build sign-in yet. It will try again.',
            });
        });

        return status(user);
    }

    /**
     * Forgets a user whose account is deleted: their sign-in ends, and their provider, key and Grok folder are
     * gone for good. Can be repeated when something failed. Their runs should have ended before.
     */
    async function forgetUser(user: string) {

        const state = stateOf(user);

        erased.add(user);
        await disconnect(user, state);
        // A program that is still ending could store something.
        await Promise.all(state.programs);
        await forgetGrok(user, state);
        states.delete(user);
    }

    /** Cleans up what people left on the disk. Meant for the start of the server and every few hours after it. Never rejects. */
    async function tidy() {

        for (const [owner, state] of states)
            if (state.leftover && !isBusy(state)) await forgetGrok(owner, state).catch((error: unknown) => console.error('Could not forget a sign-in', reasonOf(error)));

        await grok.tidy?.((owner) => {

            const state = states.get(owner);

            return state !== undefined && isBusy(state);
        });
    }

    /** Starts the sign-in of a command line tool and returns the page where the user goes on. */
    async function signIn(user: string | undefined, tool: CliId): Promise<{ url: string }> {

        const owner = ownerOf(user);

        const state = stateOf(owner);

        allow(owner);

        if (!offeredTo(owner).some((option) => option.id === tool && option.canSignIn))
            throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'TendonAI cannot start this sign-in.' });

        if (state.signIn) return { url: state.signIn.url };

        // Two clicks share one sign-in.
        if (!state.starting) {

            const others = [...states.values()].filter((other) => other !== state && other.programs.size).length;

            if (!mayUseServer(owner) && others >= signInsAtOnce)
                throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'Several people are signing in to Grok Build right now. Try again in a few minutes.' });

            count(owner, state);

            const starting = startSignIn(owner, state).finally(() => {

                if (state.starting === starting) state.starting = undefined;
            });

            state.starting = starting;
        }

        return state.starting;
    }

    async function startSignIn(owner: string, state: UserState) {

        const { cancelled } = state;

        const isWanted = () => state.cancelled === cancelled;

        state.signInProblem = undefined;
        // The new sign-in must outlive a run that still works with the old one.
        state.leftover = false;

        const { promise: ended, resolve } = Promise.withResolvers<void>();

        state.programs.add(ended);

        const end = async () => {

            await cleanUp(owner, state);
            state.programs.delete(ended);
            resolve();
        };

        let setup: CliSetup | undefined;

        let session: CliSignIn | undefined;

        try {

            setup = await checker.findGrok(owner, { prepare: true, limited: !mayUseServer(owner) });
            session = await $$grok.login(setup);

            const current = { url: session.url, cancel: session.cancel };

            session.done
                .then(
                    () => {

                        if (state.failure?.problem.code === 'not_signed_in') state.failure = undefined;
                    },
                    (error: unknown) => {

                        if (!isWanted()) return;
                        state.signInProblem = signInFailed(error, setup);
                        console.error('A sign-in to Grok Build failed: ' + state.signInProblem.title);
                    },
                )
                .finally(() => {

                    if (state.signIn === current) state.signIn = undefined;
                })
                .then(end);

            if (!isWanted()) {

                // The same one may already serve a second try.
                if (!state.starting && !state.signIn) session.cancel();
                throw new Refusal(problem('sign_in_failed', 'It was cancelled. Start it again.'));
            }

            state.signIn = current;

            return { url: session.url };
        } catch (error) {

            if (!session) void end();

            const reason = error instanceof Refusal ? error.problem : signInFailed(error, setup);

            // What is missing for a sign-in is shown with the option itself.
            if (isWanted() && !(error instanceof Refusal)) state.signInProblem = reason;
            throw new TRPCError({ code: 'PRECONDITION_FAILED', message: sentence(reason) });
        }
    }

    /** A sign-in that came to nothing leaves no files behind, or people who only try it would fill the server. */
    async function cleanUp(owner: string, state: UserState) {

        try {

            const found = await grok.find(owner);

            if ('problem' in found || (await $$grok.status(found)).signedIn) return;

            // The next try may have begun already.
            if (!isBusy(state)) await forgetGrok(owner, state);
        } catch (error) {

            console.error('Could not clean up after a sign-in', reasonOf(error));
        }
    }

    function signInFailed(error: unknown, setup: CliSetup | undefined): AgentProblem {

        const reason = checker.describe(error, { id: 'grok-build', setup });

        // Whatever stopped it, the page has to know that it was the sign-in.
        return reason.code.startsWith('cli_') ? reason : { ...reason, code: 'sign_in_failed' };
    }

    function endSignIn(state: UserState) {

        const current = state.signIn;

        state.cancelled++;
        state.starting = undefined;
        state.signIn = undefined;
        state.signInProblem = undefined;
        current?.cancel();
    }

    async function cancelSignIn(user: string | undefined) {

        endSignIn(stateOf(ownerOf(user)));

        return status(user);
    }

    async function grokOption(found: Awaited<ReturnType<typeof grok.find>>): Promise<Pick<ProviderOption, 'available' | 'problem'>> {

        if ('problem' in found) return { available: false, problem: checker.here(found.problem) };

        const { signedIn } = await $$grok.status({ loginHome: found.loginHome });

        return signedIn ? { available: true } : { available: true, problem: checker.notSignedIn(found) };
    }

    /** The person's own tools that this user may use, as they stand. */
    async function lookAtTools(owner: string, state: UserState) {

        const ids = tools?.offeredTo(owner) ?? [];

        const answers = await Promise.all(ids.map((id) => tools!.look(owner, id, { maxAgeMs: state.signIn && SIGN_IN_MS, waitMs: toolMs })));

        return new Map(ids.map((id, index) => [id, answers[index]!] as const));
    }

    async function serverProblem(server: ServerProvider | undefined): Promise<AgentProblem | undefined> {

        const reason = await server?.problem?.();

        // The person at this computer can fix it. Other users can only go another way.
        if (!reason || place === 'computer') return reason;

        return problem(reason.code, 'Only the person who runs this server can fix this. Connect your own provider to go on now.', {
            title: 'The AI provider of this server does not work',
        });
    }

    /** What the last request met, unless it is over by now. `tool`: the one of the connection as it is now, and what it says about itself. */
    async function lastFailure(owner: string, state: UserState, record: ConnectionRecord | undefined, tool: { setup: CliSetup; answer?: ToolState } | undefined) {

        // The user may have started their own server or be online again, and the list of models is free.
        // The other tools answer without a connection, so asking them would prove nothing.
        if (record && !isOwnTool(record.provider) && state.failure?.problem.code === 'unreachable' && Date.now() - (state.looked ?? 0) > lookAgainMs) {

            state.looked = Date.now();
            await examine(owner, { provider: record.provider, model: record.model }, record, limit(lookMs)).catch(() => {});
        }

        const { failure } = state;

        if (!failure) return undefined;

        const isOver =
            (PASSING.has(failure.problem.code) && Date.now() - failure.at > passingMs) ||
            // A tool that has not answered says nothing about it.
            (failure.trace !== undefined && tool && !tool.answer?.pending && failure.trace !== (await traceTool(tool.setup, tool.answer)));

        if (isOver && state.failure === failure) state.failure = undefined;

        return isOver ? undefined : failure.problem;
    }

    /** What the design agent of a user runs on, whether it can work, and what else they can choose. */
    async function status(user: string | undefined): Promise<ConnectionStatus> {

        const owner = ownerOf(user);

        const state = stateOf(owner);

        const record = await load(owner);

        const server = serverFor(owner);

        const closed = locked ? { available: false, problem: problem('not_allowed', LOCKED) } : undefined;

        const [found, own] = await Promise.all([closed ? { problem: closed.problem } : grok.find(owner), closed ? new Map<OwnToolId, ToolState>() : lookAtTools(owner, state)]);

        const forGrok = closed ?? (await grokOption(found));

        function howIs(id: ProviderId): Pick<ProviderOption, 'available' | 'problem' | 'pending'> {

            if (closed) return closed;

            if (id === 'grok-build') return forGrok;

            const tool = isOwnTool(id) ? own.get(id) : undefined;

            return { available: !tool?.problem?.code.startsWith('cli_'), problem: tool?.problem, pending: tool?.pending };
        }

        const common = {
            place,
            fallback: server?.id,
            signIn: state.signIn && { provider: 'grok-build' as const, url: state.signIn.url },
            options: offeredTo(owner).map((option) => ({ ...option, ...howIs(option.id) })),
        };

        const lost = record ? undefined : await lostTool(owner);

        if (!record && !server) return { ...common, chosen: false, ready: false, problem: state.signInProblem ?? lost ?? NOT_CONNECTED };

        const inUse = record && isOwnTool(record.provider) ? own.get(record.provider) : undefined;

        // True right now, unlike a failure, which is what the last request met. A tool that takes its time is no problem yet.
        const now = record ? (inUse?.pending ? undefined : howIs(record.provider).problem) : await serverProblem(server);

        const setup = !record ? server?.setup : record.provider === 'grok-build' && !('problem' in found) ? found : inUse?.setup;

        const last = await lastFailure(owner, state, record, setup && { setup, answer: inUse });

        const how = {
            chosen: true,
            // After a refusal only a new key helps. The key of the server is not the user's to change.
            ready: !now && !(record && last?.code === 'key_refused'),
            problem: state.signInProblem ?? now ?? last ?? lost,
        };

        if (!record) return { ...common, ...how, provider: server?.id, source: 'server', model: ModelIdZod.safeParse(server?.model).data };

        return { ...common, ...how, provider: record.provider, source: 'own', model: record.model, keyEnding: record.apiKey?.slice(-4), baseUrl: record.baseUrl };
    }

    /** Ends what would outlive the server. */
    function close() {

        for (const { signIn } of states.values()) signIn?.cancel();
    }

    return { provider, status, check, save, remove, signIn, cancelSignIn, forgetUser, tidy, close };
}
