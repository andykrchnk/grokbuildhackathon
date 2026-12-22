import { z } from 'zod';

import {
    AddToRunResultZod,
    AgentModelZod,
    ChatMessageZod,
    DesignPreviewZod,
    ExperimentEventZod,
    ExperimentZod,
    IdentifierZod,
    SendMessageResultZod,
    SuggestionZod,
    type AddToRunInput,
    type ExperimentEvent,
    type ExperimentInput,
    type SendMessageInput,
} from '@repo/types';
import type { AppRouter } from '@/shared/api/router';

// Relative so node:test can load this module without the @/ alias.
import { apiFetch } from '../../../shared/api/http.ts';

export class ChatError extends Error {}

type Api = ReturnType<AppRouter['createCaller']>;

async function post(path: string, input: unknown) {

    const response = await apiFetch('/trpc/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(15000),
    });

    if (response.status === 501)
        throw new ChatError(
            'The design agent is disabled. Install Grok Build CLI, set AGENT_PROVIDER=grok with GROK_BIN/GROK_LOGIN_HOME, restart the server, then authorize in the agent panel.',
        );

    if (response.status === 409) throw new ChatError('A request is already running. Please wait and try again.');

    if (!response.ok) throw new ChatError('Could not reach the design agent. Check the server and try again.');

    if (response.status === 204) return;

    return z.object({ result: z.object({ data: z.unknown().optional() }) }).parse(await response.json()).result.data;
}

export async function loadPreview(experimentId: string) {

    const response = await apiFetch('/trpc/experiment.preview?input=' + encodeURIComponent(JSON.stringify({ experimentId })), {
        cache: 'no-store',
        signal: AbortSignal.timeout(20000),
    });

    if (!response.ok) throw new ChatError('Could not load the new model.');

    return z.object({ result: z.object({ data: DesignPreviewZod }) }).parse(await response.json()).result.data;
}

export async function loadDraft(input: Parameters<Api['agent']['preview']>[0], signal: AbortSignal) {

    const response = await apiFetch('/trpc/agent.preview?input=' + encodeURIComponent(JSON.stringify(input)), {
        cache: 'no-store',
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    });

    if (!response.ok) throw new ChatError('Draft unavailable');

    return z.object({ result: z.object({ data: DesignPreviewZod.nullable() }) }).parse(await response.json()).result.data;
}

/** @deprecated The server creates and links the experiment on a design's first message. */
export async function createExperiment(requirements: string) {

    const input: ExperimentInput = {
        task: { requirements },
        environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] },
        objectives: [],
    };

    return ExperimentZod.parse(await post('experiment.create', input)).id;
}

type SendInput = { experimentId: string; message: string };

/** Longer than any run, which can take 45 minutes. */
const RUN_LIMIT = 50 * 60000;

type Session = Parameters<Api['agent']['cancel']>[0];

export async function cancel(session: Session) {

    await post('agent.cancel', session);
}

/** @deprecated Experiment-scoped send flow; designs use sendMessage and watchEvents. */
export async function stream(input: SendInput, onStart: (session: Session) => void, onEvent: (event: ExperimentEvent) => void) {

    const { experimentId } = input;

    const source = new EventSource('/trpc/agent.events?input=' + encodeURIComponent(JSON.stringify({ experimentId })));

    const done = Promise.withResolvers<void>();

    const pending: ExperimentEvent[] = [];

    let sessionId: string | undefined;

    let closed = false;

    function receive(event: ExperimentEvent) {

        if (closed || event.experimentId !== experimentId || !('sessionId' in event)) return;

        // A fast provider can emit before the mutation response arrives.
        if (!sessionId) {

            pending.push(event);

            return;
        }

        if (event.sessionId !== sessionId) return;

        if (event.type === 'agent.started') {

            clearTimeout(deadline);
            deadline = setTimeout(disconnect, RUN_LIMIT);
        }

        onEvent(event);

        if (event.type === 'agent.completed' || event.type === 'agent.failed' || event.type === 'agent.cancelled') done.resolve();
    }

    function disconnect() {

        done.reject(new ChatError('Lost the live connection. Check the server and try again.'));
    }

    let deadline = setTimeout(disconnect, 15000);

    source.onerror = disconnect;
    source.addEventListener('serialized-error', disconnect);
    source.addEventListener('return', disconnect);
    source.onmessage = ({ data }) => {

        try {

            receive(ExperimentEventZod.parse(JSON.parse(data)));
        } catch {

            disconnect();
        }
    };

    source.addEventListener(
        'connected',
        async () => {

            clearTimeout(deadline);
            deadline = setTimeout(disconnect, RUN_LIMIT);

            try {

                const result = await post('agent.sendMessage', input);

                sessionId = z.object({ sessionId: IdentifierZod }).parse(result).sessionId;

                if (closed) return;
                onStart({ experimentId, sessionId });
                pending.forEach(receive);
            } catch (error) {

                done.reject(error);
            }
        },
        { once: true },
    );

    try {

        await done.promise;
    } finally {

        closed = true;
        clearTimeout(deadline);
        source.close();
    }
}

// Design-scoped chat: one stored conversation per design.

function failure(status: number): never {

    if (status === 404) throw new ChatError('This design is no longer available.');

    if (status === 501)
        throw new ChatError(
            'The design agent is disabled. Install Grok Build CLI, set AGENT_PROVIDER=grok with GROK_BIN/GROK_LOGIN_HOME, restart the server, then authorize in the agent panel.',
        );

    if (status === 409) throw new ChatError('A request is already running. Please wait and try again.');

    if (status === 429) throw new ChatError('The assistant is busy with other designs. Try again in a few minutes.');

    if (status === 408) throw new ChatError('That took too long. Try again.');

    throw new ChatError('Could not reach the design agent. Check the server and try again.');
}

async function call<T>(path: string, schema: z.ZodType<T>, init: RequestInit) {

    let response: Response;

    try {

        response = await apiFetch('/trpc/' + path, init);
    } catch {

        throw new ChatError('Could not reach the design agent. Check the server and try again.');
    }

    if (!response.ok) failure(response.status);

    return z.object({ result: z.object({ data: schema }) }).parse(await response.json()).result.data;
}

/** The design's stored conversation, ordered by seq. */
export function loadHistory(designId: string, signal?: AbortSignal) {

    const timeout = AbortSignal.timeout(15000);

    return call('chat.history?input=' + encodeURIComponent(JSON.stringify({ designId })), z.array(ChatMessageZod), {
        cache: 'no-store',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
}

/** Models the design agent can run, default first and empty when the provider offers no choice, whether it can lead a team, and whether a run reads messages while it works. */
export function loadModels() {

    return call('agent.models', z.object({ models: z.array(AgentModelZod), teams: z.boolean().default(false), additions: z.boolean().default(false) }), {
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
    });
}

/** Rewrites a draft into a clearer prompt for the whole design; nothing is stored. */
export async function enhancePrompt({ text, designId }: Parameters<Api['agent']['enhancePrompt']>[0]) {

    const result = await call('agent.enhancePrompt', z.object({ text: z.string() }), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, designId }),
        signal: AbortSignal.timeout(70000),
    });

    return result.text;
}

/** Where the design could go next; empty when there is nothing to offer. */
export async function suggestNext(designId: string, signal?: AbortSignal) {

    const timeout = AbortSignal.timeout(30000);

    const result = await call('agent.suggest', z.object({ suggestions: z.array(SuggestionZod) }), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ designId }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });

    return result.suggestions;
}

/** The text to append to a draft at the caret, exactly as returned; empty when nothing sensible follows. */
export async function completeDraft(input: Parameters<Api['agent']['complete']>[0], signal: AbortSignal) {

    const result = await call('agent.complete', z.object({ completion: z.string() }), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
        signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    });

    return result.completion;
}

/** Stores the prompt and starts a run; retrying with the same clientMessageId is idempotent. */
export function sendMessage(input: SendMessageInput) {

    return call('agent.sendMessage', SendMessageResultZod, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ designId: input.designId, clientMessageId: input.clientMessageId, message: input.message, model: input.model, team: input.team }),
        signal: AbortSignal.timeout(20000),
    });
}

/** Gives the live run a message it reads with its next step; repeating it with the same ID is harmless. */
export async function addToRun(input: AddToRunInput) {

    const { accepted } = await call('agent.addToRun', AddToRunResultZod, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(10000),
    });

    return accepted;
}

/**
 * Opens the experiment's live events. Resolves once the stream is connected;
 * afterwards every parsed event goes to onEvent and the first failure to
 * onLost. Aborting the signal closes the stream silently.
 */
export function watchEvents(experimentId: string, handlers: { onEvent: (event: ExperimentEvent) => void; onLost: () => void }, signal: AbortSignal, sessionId?: string) {

    const connected = Promise.withResolvers<void>();

    const source = new EventSource('/trpc/agent.events?input=' + encodeURIComponent(JSON.stringify({ experimentId, sessionId })), { withCredentials: true });

    let open = false;

    let closed = false;

    const close = () => {

        if (closed) return;
        closed = true;
        clearTimeout(deadline);
        source.close();
    };

    const lose = () => {

        if (closed) return;
        close();

        if (open) handlers.onLost();
        else connected.reject(new ChatError('Lost the live connection. Check the server and try again.'));
    };

    const deadline = setTimeout(lose, 15000);

    signal.addEventListener(
        'abort',
        () => {

            close();
            connected.reject(signal.reason);
        },
        { once: true },
    );

    source.onerror = lose;
    source.addEventListener('serialized-error', lose);
    source.addEventListener('return', lose);
    source.onmessage = ({ data }) => {

        if (closed) return;

        let event: ExperimentEvent;

        try {

            event = ExperimentEventZod.parse(JSON.parse(data));
        } catch {

            lose();

            return;
        }

        handlers.onEvent(event);
    };

    source.addEventListener(
        'connected',
        () => {

            clearTimeout(deadline);
            open = true;
            connected.resolve();
        },
        { once: true },
    );

    if (signal.aborted) {

        close();
        connected.reject(signal.reason);
    }

    return connected.promise;
}
