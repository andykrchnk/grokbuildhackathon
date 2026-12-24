import { TRPCError } from '@trpc/server';

import { AgentError, type AgentProvider, type CliSetup, type CliSignIn } from '@repo/agent';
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
    type SignIn,
} from '@repo/types';

import { HOME_TOOLS, isCli, TOOLS, type HomeToolId } from './cli-tools.ts';
import { createChecker, Refusal, type CheckOptions } from './connection-check.ts';
import { NOT_CONNECTED, notOfferedAnyMore, problem, sentence } from './connection-problems.ts';
import { brokenProvider, watchProvider } from './connection-watch.ts';
import { reasonOf, traceFiles, traceSignIn, type GrokSetup } from './grok-host.ts';
import { CHECKS_PER_MINUTE, MAX_CLAUDE_SIGN_INS, MAX_SIGN_INS } from './limits.ts';
import { optionOf, optionsFor } from './provider-options.ts';
import { timeLimit } from './time-limit.ts';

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
    signInsAtOnce: MAX_SIGN_INS,
    claudeSignInsAtOnce: MAX_CLAUDE_SIGN_INS,
    /** How long a tool may take to say what it thinks of the code that the user brought. The web app waits 60 s. */
    finishMs: 30_000,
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
    id: ProviderId;
    problem: AgentProblem;
    at: number;
    from: 'run' | 'ask';
    /** The tool it was met with, as soon as that has said how it stands. */
    trace?: string;
}

/** What goes on in the home folder of one tool of a user. */
interface HomeState {
    /** What works there: runs, and for the tools of USER_TOOLS also checks and sign-ins, because each start loads what lies in the home. */
    uses: number;
    /** How many of them are runs. */
    runs: number;
    /** A run may have left files there that no other one may load. */
    isDirty?: boolean;
    /** The last cleaning before something started. Whatever starts meanwhile waits for it too. */
    cleaned?: Promise<void>;
    /** A forgotten sign-in can still be on the disk, because a run stores it again or it could not be deleted. */
    leftover?: boolean;
}

/** A sign-in that waits for the user in the browser. */
interface Waiting extends Pick<CliSignIn, 'cancel' | 'submit'> {
    shown: SignIn;
    /** Its program is gone and what it left is cleaned up. */
    ended: Promise<void>;
}

interface UserState {
    /** The provider handed out last, until the connection behind it changes. */
    current?: { identity: string; provider: AgentProvider };
    failure?: Failure;
    /** When the status last asked a provider that could not be reached. */
    looked?: number;
    homes: Record<HomeToolId, HomeState>;
    /** There is one sign-in at a time, whatever the tool. */
    starting?: { tool: HomeToolId; work: Promise<SignIn> };
    signIn?: Waiting;
    /** Why the last sign-in came to nothing. */
    signInFailure?: { tool: HomeToolId; problem: AgentProblem };
    /** Counts the cancelled sign-ins, so one that only then gets its page is ended too. */
    cancelled: number;
    /** Each sign-in program that still runs and its tool, also when it was cancelled a moment ago. */
    programs: Map<Promise<void>, HomeToolId>;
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

export type Connections = ReturnType<typeof createConnections>;

export function createConnections({ store, server: shared, mayUseServer = (owner) => !owner.startsWith('acct:'), locked = false, limits, ...options }: ConnectionsOptions) {

    const { place, grok, tools, demo } = options;

    const { checkMs, probeMs, checksAtOnce, checksPerMinute, accountChecksPerMinute, signInsAtOnce, claudeSignInsAtOnce, finishMs, passingMs, lookMs, lookAgainMs, toolMs } = {
        ...LIMITS,
        ...limits,
    };

    const offeredTo = (owner: string) => optionsFor({ place, demo: demo !== undefined, tools: tools?.offeredTo(owner) ?? [], userTools: grok.userTools?.ids });

    const checker = createChecker({ ...options, offeredTo });

    const { ownTool, userTool, homeTool } = checker;

    const states = new Map<string, UserState>();

    /** Users who are gone for good. A request that was on its way must not connect anything for them. */
    const erased = new Set<string>();

    /** The provider of the server, for those who may use it. Asked for each time, because a role can change at any moment. */
    const serverFor = (owner: string) => (mayUseServer(owner) ? shared : undefined);

    const ownerOf = (user: string | undefined) => user ?? EVERYBODY;

    function stateOf(owner: string) {

        let state = states.get(owner);

        if (!state) {

            state = {
                homes: { 'grok-build': { uses: 0, runs: 0 }, 'claude-code': { uses: 0, runs: 0 }, codex: { uses: 0, runs: 0 } },
                cancelled: 0,
                programs: new Map(),
                checking: 0,
                checked: [],
                changes: 0,
            };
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

        return id && isCli(id) && !offeredTo(owner).some((option) => option.id === id) ? notOfferedAnyMore(optionOf(id), serverFor(owner) !== undefined) : undefined;
    }

    function allow(owner: string) {

        if (locked) throw new TRPCError({ code: 'FORBIDDEN', message: LOCKED });

        if (erased.has(owner)) throw new TRPCError({ code: 'FORBIDDEN', message: 'This account was deleted.' });
    }

    /** Whether somebody signs in to this tool right now. */
    const isSigningIn = ({ starting, signIn }: UserState, tool: HomeToolId) => starting?.tool === tool || signIn?.shown.provider === tool;

    /** Whether the home folder of this tool is needed right now. */
    const isBusy = (state: UserState, tool: HomeToolId) => state.homes[tool].uses > 0 || isSigningIn(state, tool);

    /** Deletes a sign-in of a user from the disk. What fails now, and what a run stores after it, is deleted later. */
    async function forgetHome(owner: string, state: UserState, tool: HomeToolId) {

        const home = state.homes[tool];

        home.leftover = true;
        await grok.forget(owner, { tool, forever: erased.has(owner) });

        if (!home.uses) home.leftover = false;
    }

    /** Deletes the sign-ins of a user to all tools, also to one that is not offered any more. One that fails keeps none of the others. Returns what failed. */
    async function forgetHomes(owner: string, state: UserState) {

        const results = await Promise.allSettled(HOME_TOOLS.map((tool) => forgetHome(owner, state, tool)));

        return HOME_TOOLS.flatMap((tool, index) => {

            const result = results[index]!;

            return result.status === 'rejected' ? [{ tool, error: result.reason as unknown }] : [];
        });
    }

    /**
     * Counts something that works in the home folder of a tool. Until it ends, the CLI can store its sign-in, also after
     * the user removed it, and it keeps the conversation. In the home of a tool from USER_TOOLS the model can write any
     * file, so nothing starts there before the files of the last run are gone.
     */
    async function holdHome(owner: string, state: UserState, tool: HomeToolId, isRun = true) {

        const home = state.homes[tool];

        const { name } = optionOf(tool);

        const hosted = userTool(tool);

        const add = (change: 1 | -1) => {

            home.uses += change;

            if (isRun) home.runs += change;
        };

        add(1);

        try {

            // A sign-in can wait for minutes, and it must not carry the files of one run over to whatever starts next.
            const isFirst = home.uses === 1 || (home.isDirty && home.runs === (isRun ? 1 : 0));

            if (hosted && isFirst)
                home.cleaned = grok.userTools?.clean(owner, hosted).then(() => {

                    home.isDirty = false;
                });
            await home.cleaned;
            home.isDirty ||= isRun;
        } catch (error) {

            add(-1);
            console.error('Could not clean a ' + name + ' folder before a start', reasonOf(error));
            throw new AgentError('The server could not prepare your ' + name + ' folder, so nothing was started. Try again later.', 'cli_broken', { cause: error });
        }

        return async () => {

            add(-1);

            if (home.uses) return;

            const isRunning = () => home.uses > 0;

            const clean = () => (hosted ? grok.userTools?.clean(owner, hosted, isRunning) : grok.forgetChats?.(owner, isRunning));

            // The answer of the run is there already, so nothing that fails here may take it away. `tidy` tries again.
            await (home.leftover ? forgetHome(owner, state, tool) : clean())?.catch((error: unknown) =>
                console.error('Could not clean a ' + name + ' folder after a run', reasonOf(error)),
            );
        };
    }

    /** The same for a check or a sign-in, which only matter to the tools of USER_TOOLS. */
    async function holdUserTool(owner: string, state: UserState, id: ProviderId) {

        const tool = userTool(id);

        return tool && holdHome(owner, state, tool, false);
    }

    interface Source {
        identity: string;
        owner: string;
        id: ProviderId;
        key?: string;
        setup?: CliSetup;
        hold?: () => Promise<() => Promise<void>>;
        make: () => AgentProvider;
    }

    /** What a failed request says about the account, for the status. */
    function remember(error: AgentError, { id, key, setup }: Source) {

        const reason = checker.describe(error, { id, key, setup });

        // No free check can see new credit, so the user has to know what does. The limit of a tool only has to be waited for.
        return reason.code === 'no_credit' && !isCli(id) ? { ...reason, hint: 'Your next request shows whether it worked.' } : reason;
    }

    /** Changes when a tool is replaced or somebody signs in again. The files of a sign-in are looked at only where the app started it; the other tools are asked, and `answer` is what they said. */
    async function traceTool(id: ProviderId, setup: CliSetup, answer?: ToolState) {

        return answer ? (await traceFiles([setup.executable])) + (answer.problem?.code ?? '') : traceSignIn(homeTool(id) ?? 'grok-build', setup);
    }

    /** An error of a run for the chat. A tool speaks to the person at its computer, and whoever signed in to it here is somebody else. */
    function reword(error: AgentError, id: ProviderId) {

        const reason = checker.describe(error, { id });

        const isNew = reason.code.startsWith('cli_') || reason.code === 'not_signed_in';

        return new AgentError(isNew ? sentence(reason) : reason.detail, error.code);
    }

    /** The provider in use, made anew only when what is behind it changed. */
    function use(state: UserState, source: Source) {

        const { identity, owner, id, key, setup, hold, make } = source;

        if (state.current?.identity === identity) return state.current.provider;

        const isCurrent = () => state.current?.provider === watched;

        const own = ownTool(id);

        // A tool can take its time to say how it stands, and nobody waits for that.
        const trace = async (failure: Failure, tool: CliSetup) => {

            failure.trace = await traceTool(id, tool, own && (await tools?.look(owner, own)));
        };

        const watched = watchProvider(make(), {
            key,
            hold,
            reword: userTool(id) && ((error) => reword(error, id)),
            failed(error, from) {

                if (!error.code || !REMEMBERED.has(error.code)) return;

                if (own) tools?.doubt(own);

                if (!isCurrent()) return;

                const failure: Failure = { id, problem: remember(error, source), at: Date.now(), from };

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

            const tool = homeTool(record.provider);

            return use(state, {
                // The environment stays the same as long as the server runs, and is nothing to keep in a text.
                identity: JSON.stringify([record, { ...setup, env: undefined }]),
                owner,
                id: record.provider,
                key: record.apiKey,
                setup,
                hold: tool && (() => holdHome(owner, state, tool)),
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

        const held = async (stored: ConnectionRecord | undefined) => {

            const release = await holdUserTool(owner, state, input.provider);

            try {

                return await work(stored);
            } finally {

                await release?.();
            }
        };

        try {

            const stored = await load(owner);

            return await held(stored).catch((error: unknown): ConnectionCheck => ({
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

            const { record, models } = await examine(owner, input, stored, timeLimit(checkMs, signal));

            return { ok: true, models, model: record.model };
        });
    }

    /** Checks an entry, proves it with one tiny request and then uses it from the next run on. */
    async function save(user: string | undefined, input: ConnectionInput, signal?: AbortSignal): Promise<ConnectionCheck> {

        const owner = ownerOf(user);

        const state = stateOf(owner);

        return checked(owner, input, async (stored) => {

            const change = ++state.changes;

            const time = timeLimit(checkMs, signal);

            const { record, models, setup } = await within(time, checker.examine(owner, input, stored, time));

            if (record.provider === 'custom' && !record.model)
                throw new Refusal(problem('model_unavailable', 'This server lists no model. Load one there, or enter its name.', { title: 'Choose a model' }));

            const proof = timeLimit(probeMs, signal);

            // The check has just asked such a tool the same, and each time starts a program of the server.
            if (!userTool(record.provider)) await within(proof, Promise.resolve(checker.create(record, setup).probe?.(proof)));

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
            state.signInFailure = undefined;

            const tool = homeTool(record.provider);

            if (tool) state.homes[tool].leftover = false;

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

    /** Forgets the user's own provider, key and sign-ins. What the server brings works again, for those who may use it. */
    async function remove(user: string | undefined) {

        const owner = ownerOf(user);

        const state = stateOf(owner);

        allow(owner);
        await disconnect(owner, state);

        const failed = await forgetHomes(owner, state);

        for (const { error } of failed) console.error('Could not forget a sign-in', reasonOf(error));

        if (failed.length)
            throw new TRPCError({
                code: 'INTERNAL_SERVER_ERROR',
                message:
                    'Your provider is disconnected, but the server could not delete your ' +
                    failed.map(({ tool }) => optionOf(tool).name).join(' and ') +
                    ' sign-in yet. It will try again.',
            });

        return status(user);
    }

    /**
     * Forgets a user whose account is deleted: their sign-in ends, and their provider, key and home folders are
     * gone for good. Can be repeated when something failed. Their runs should have ended before.
     */
    async function forgetUser(user: string) {

        const state = stateOf(user);

        erased.add(user);
        await disconnect(user, state);
        // A program that is still ending could store something.
        await Promise.all(state.programs.keys());

        const [failed] = await forgetHomes(user, state);

        if (failed) throw failed.error;
        states.delete(user);
    }

    /** Cleans up what people left on the disk. Meant for the start of the server and every few hours after it. Never rejects. */
    async function tidy() {

        for (const [owner, state] of states)
            for (const tool of HOME_TOOLS)
                if (state.homes[tool].leftover && !isBusy(state, tool))
                    await forgetHome(owner, state, tool).catch((error: unknown) => console.error('Could not forget a sign-in', reasonOf(error)));

        await grok.tidy?.((owner, tool) => {

            const state = states.get(owner);

            return state !== undefined && isBusy(state, tool);
        });
    }

    /** Starts the sign-in of a command line tool and returns the page where the user goes on. */
    async function signIn(user: string | undefined, id: CliId): Promise<SignIn> {

        const owner = ownerOf(user);

        const state = stateOf(owner);

        allow(owner);

        const tool = homeTool(id);

        if (!tool || !offeredTo(owner).some((option) => option.id === id && option.canSignIn))
            throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'TendonAI cannot start this sign-in.' });

        // Two clicks share one sign-in.
        if (state.signIn?.shown.provider === tool) return state.signIn.shown;

        if (state.starting?.tool === tool) return state.starting.work;

        if (!mayUseServer(owner) && isCrowded(state, tool))
            throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'Several people are signing in to ' + optionOf(tool).name + ' right now. Try again in a few minutes.' });

        count(owner, state);

        // One for another tool, which the page does not show any more.
        if (state.signIn || state.starting) endSignIn(state);

        const work = startSignIn(owner, state, tool).finally(() => {

            if (state.starting?.work === work) state.starting = undefined;
        });

        state.starting = { tool, work };

        return work;
    }

    /** Whether the sign-ins of the others take all the room there is for programs that only wait. */
    function isCrowded(state: UserState, tool: HomeToolId) {

        const others = [...states.values()].filter((other) => other !== state).map(({ programs }) => [...programs.values()]);

        if (others.filter((programs) => programs.length).length >= signInsAtOnce) return true;

        return tool === 'claude-code' && others.filter((programs) => programs.includes(tool)).length >= claudeSignInsAtOnce;
    }

    async function startSignIn(owner: string, state: UserState, tool: HomeToolId): Promise<SignIn> {

        const { cancelled } = state;

        const isWanted = () => state.cancelled === cancelled;

        state.signInFailure = undefined;
        // The new sign-in must outlive a run that still works with the old one.
        state.homes[tool].leftover = false;

        const { promise: ended, resolve } = Promise.withResolvers<void>();

        state.programs.set(ended, tool);

        let release: Awaited<ReturnType<typeof holdUserTool>>;

        const end = async () => {

            await release?.();
            await cleanUp(owner, state, tool);
            state.programs.delete(ended);
            resolve();
        };

        let setup: CliSetup | undefined;

        let session: CliSignIn | undefined;

        try {

            const { login } = TOOLS[tool];

            if (!login) throw new Refusal(problem('sign_in_failed', 'TendonAI cannot start this sign-in.'));

            setup = await checker.findHome(owner, { tool, prepare: true, limited: !mayUseServer(owner) });
            release = await holdUserTool(owner, state, tool);
            session = await login(setup);

            const { url, code, submit, cancel } = session;

            const current: Waiting = { shown: { provider: tool, url, code, asksForCode: submit && true }, submit, cancel, ended };

            session.done
                .then(
                    () => {

                        if (state.failure?.id === tool && state.failure.problem.code === 'not_signed_in') state.failure = undefined;
                    },
                    (error: unknown) => {

                        if (!isWanted()) return;

                        const reason = signInFailed(error, tool, setup);

                        state.signInFailure = { tool, problem: reason };
                        console.error('A sign-in to ' + optionOf(tool).name + ' failed: ' + reason.title);
                    },
                )
                .finally(() => {

                    if (state.signIn === current) state.signIn = undefined;
                })
                .then(end);

            if (!isWanted()) {

                // The same one may already serve a second try.
                if (!isSigningIn(state, tool)) session.cancel();
                throw new Refusal(problem('sign_in_failed', 'It was cancelled. Start it again.'));
            }

            state.signIn = current;

            return current.shown;
        } catch (error) {

            if (!session) void end();

            const reason = error instanceof Refusal ? error.problem : signInFailed(error, tool, setup);

            // What is missing for a sign-in is shown with the option itself.
            if (isWanted() && !(error instanceof Refusal)) state.signInFailure = { tool, problem: reason };
            throw new TRPCError({ code: 'PRECONDITION_FAILED', message: sentence(reason) });
        }
    }

    /** A sign-in that came to nothing leaves no files behind, or people who only try it would fill the server. */
    async function cleanUp(owner: string, state: UserState, tool: HomeToolId) {

        try {

            const found = await grok.find(owner, { tool });

            if ('problem' in found || (await checker.isSignedIn(tool, found))) return;

            // The next try may have begun already.
            if (!isBusy(state, tool)) await forgetHome(owner, state, tool);
        } catch (error) {

            console.error('Could not clean up after a sign-in', reasonOf(error));
        }
    }

    function signInFailed(error: unknown, tool: HomeToolId, setup: CliSetup | undefined): AgentProblem {

        const reason = checker.describe(error, { id: tool, setup });

        // Whatever stopped it, the page has to know that it was the sign-in. Of several tools it finds the right one by this code.
        return reason.code.startsWith('cli_') && !userTool(tool) ? reason : { ...reason, code: 'sign_in_failed' };
    }

    function endSignIn(state: UserState) {

        const current = state.signIn;

        state.cancelled++;
        state.starting = undefined;
        state.signIn = undefined;
        state.signInFailure = undefined;
        current?.cancel();
    }

    async function cancelSignIn(user: string | undefined) {

        endSignIn(stateOf(ownerOf(user)));

        return status(user);
    }

    /** Brings the code that the page of a sign-in showed to the program that waits for it, and says how that went. */
    async function finishSignIn(user: string | undefined, code: string): Promise<ConnectionStatus> {

        const owner = ownerOf(user);

        const state = stateOf(owner);

        const { signIn: current } = state;

        allow(owner);

        if (!current?.submit) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'No sign-in waits for a code any more. Start it again.' });

        count(owner, state);

        try {

            // The program takes only one, so a second click just waits with the first one.
            current.submit(code);
        } catch {

            // Its error could repeat the code. The program ends by itself when it got none.
            console.error('Could not hand over the code of a sign-in');
        }

        await within(timeLimit(finishMs), current.ended).catch(() => {});

        return status(user);
    }

    type HomeState = { option: Pick<ProviderOption, 'available' | 'problem' | 'pending'>; setup?: CliSetup };

    /** How a tool stands that this user signs in to in the app. Looks at files only. */
    async function lookAtHome(owner: string, tool: HomeToolId): Promise<HomeState> {

        const found = await grok.find(owner, { tool });

        if ('problem' in found) return { option: { available: false, problem: checker.here(found.problem) } };

        const signedIn = await checker.isSignedIn(tool, found);

        return { option: { available: true, problem: signedIn ? undefined : checker.notSignedIn(tool, found) }, setup: found };
    }

    /** The same for the page. While the server starts, a tool that hangs must not keep it from everybody. */
    const waitForHome = (owner: string, tool: HomeToolId): Promise<HomeState> =>
        Promise.race([lookAtHome(owner, tool), Bun.sleep(toolMs).then(() => ({ option: { available: true, pending: true } }))]);

    /** The person's own tools that this user may use, as they stand. */
    async function lookAtTools(owner: string, state: UserState) {

        const ids = tools?.offeredTo(owner) ?? [];

        const answers = await Promise.all(ids.map((id) => tools!.look(owner, id, { maxAgeMs: state.signIn && SIGN_IN_MS, waitMs: toolMs })));

        return new Map<ProviderId, ToolState>(ids.map((id, index) => [id, answers[index]!]));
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
    async function lastFailure(owner: string, state: UserState, record: ConnectionRecord | undefined, tool: { id: ProviderId; setup: CliSetup; answer?: ToolState } | undefined) {

        // The user may have started their own server or be online again, and the list of models is free.
        // The tools other than Grok Build answer without a connection, so asking them would prove nothing.
        if (
            record &&
            (!isCli(record.provider) || record.provider === 'grok-build') &&
            state.failure?.problem.code === 'unreachable' &&
            Date.now() - (state.looked ?? 0) > lookAgainMs
        ) {

            state.looked = Date.now();
            await examine(owner, { provider: record.provider, model: record.model }, record, timeLimit(lookMs)).catch(() => {});
        }

        const { failure } = state;

        if (!failure) return undefined;

        const isOver =
            (PASSING.has(failure.problem.code) && Date.now() - failure.at > passingMs) ||
            // A tool that has not answered says nothing about it.
            (failure.trace !== undefined && tool && !tool.answer?.pending && failure.trace !== (await traceTool(tool.id, tool.setup, tool.answer)));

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

        const offered = offeredTo(owner);

        const inHomes = closed ? [] : HOME_TOOLS.filter((tool) => offered.some((option) => option.id === tool && homeTool(tool)));

        const [homes, own] = await Promise.all([
            Promise.all(inHomes.map(async (tool) => [tool, await waitForHome(owner, tool)] as const)).then((entries) => new Map<ProviderId, (typeof entries)[number][1]>(entries)),
            closed ? new Map<ProviderId, ToolState>() : lookAtTools(owner, state),
        ]);

        function howIs(id: ProviderId): Pick<ProviderOption, 'available' | 'problem' | 'pending'> {

            const home = homes.get(id);

            if (closed || home) return closed ?? home!.option;

            const tool = own.get(id);

            return { available: !tool?.problem?.code.startsWith('cli_'), problem: tool?.problem, pending: tool?.pending };
        }

        const { signInFailure } = state;

        // With several tools to sign in to, the page has to know which one it was.
        const refused = grok.userTools && signInFailure?.problem.code === 'sign_in_failed' ? signInFailure : undefined;

        const common = {
            place,
            fallback: server?.id,
            signIn: state.signIn?.shown,
            options: offered.map((option) => ({ ...option, ...howIs(option.id), ...(refused?.tool === option.id && { problem: refused.problem }) })),
        };

        const lost = record ? undefined : await lostTool(owner);

        if (!record && !server) return { ...common, chosen: false, ready: false, problem: signInFailure?.problem ?? lost ?? NOT_CONNECTED };

        const inUse = record && own.get(record.provider);

        // True right now, unlike a failure, which is what the last request met. A tool that takes its time is no problem yet.
        const now = record ? (inUse?.pending ? undefined : howIs(record.provider).problem) : await serverProblem(server);

        const id = record?.provider ?? server!.id;

        const setup = record ? (homes.get(id)?.setup ?? inUse?.setup) : server?.setup;

        const last = await lastFailure(owner, state, record, setup && { id, setup, answer: inUse });

        const how = {
            chosen: true,
            // After a refusal only a new key helps. The key of the server is not the user's to change.
            ready: !now && !(record && last?.code === 'key_refused'),
            problem: signInFailure?.problem ?? now ?? last ?? lost,
        };

        if (!record) return { ...common, ...how, provider: server?.id, source: 'server', model: ModelIdZod.safeParse(server?.model).data };

        return { ...common, ...how, provider: record.provider, source: 'own', model: record.model, keyEnding: record.apiKey?.slice(-4), baseUrl: record.baseUrl };
    }

    /** Ends what would outlive the server. */
    function close() {

        for (const { signIn } of states.values()) signIn?.cancel();
    }

    return { provider, status, check, save, remove, signIn, finishSignIn, cancelSignIn, forgetUser, tidy, close };
}
