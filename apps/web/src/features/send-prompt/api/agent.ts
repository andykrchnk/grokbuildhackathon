import { z } from 'zod';

import {
    AddToRunResultZod,
    AgentModelZod,
    ChatMessageZod,
    DesignPreviewZod,
    ExperimentEventZod,
    ProviderIdZod,
    SavedTeamZod,
    SendMessageResultZod,
    SuggestionZod,
    TeamProviderZod,
    type AddToRunInput,
    type ExperimentEvent,
    type SendMessageInput,
    type TeamAgent,
} from '@repo/types';
import type { AppRouter } from '@/shared/api/router';

// Relative so node:test can load this module without the @/ alias.
import { apiFetch } from '../../../shared/api/http.ts';
import { sentenceOf } from '../../../shared/api/refusal.ts';

export class ChatError extends Error {}

const NOT_CONNECTED = 'No AI provider is ready. Choose one or fix it under AI provider, then send this again.';

type Api = ReturnType<AppRouter['createCaller']>;

async function post(path: string, input: unknown) {

    const response = await apiFetch('/trpc/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(15000),
    });

    if (response.status === 501 || response.status === 412) throw new ChatError(NOT_CONNECTED);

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

type Session = Parameters<Api['agent']['cancel']>[0];

export async function cancel(session: Session) {

    await post('agent.cancel', session);
}

// Design-scoped chat: one stored conversation per design.

async function failure(response: Response): Promise<never> {

    const { status } = response;

    if (status === 404) throw new ChatError('This design is no longer available.');

    if (status === 501 || status === 412) throw new ChatError(NOT_CONNECTED);

    if (status === 409) throw new ChatError('A request is already running. Please wait and try again.');

    if (status === 429) throw new ChatError((await sentenceOf(response)) ?? 'The assistant is busy with other designs. Try again in a few minutes.');

    if (status === 408) throw new ChatError('That took too long. Try again.');

    // Such as an AI in the team that is not connected any more. Without the reason nobody would know what to change.
    const refusal = status === 400 ? await sentenceOf(response) : undefined;

    if (refusal) throw new ChatError(refusal);

    throw new ChatError('Could not reach the design agent. Check the server and try again.');
}

async function call<T>(path: string, schema: z.ZodType<T>, init: RequestInit) {

    let response: Response;

    try {

        response = await apiFetch('/trpc/' + path, init);
    } catch {

        throw new ChatError('Could not reach the design agent. Check the server and try again.');
    }

    if (!response.ok) await failure(response);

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

const ModelsZod = z.object({
    models: z.array(AgentModelZod),
    teams: z.boolean().default(false),
    additions: z.boolean().default(false),
    provider: ProviderIdZod.optional(),
    crew: z.array(TeamProviderZod).default([]),
    programs: z.int().optional(),
});

/**
 * Models the design agent can run, default first and empty when the provider offers no choice, whether it can lead a team, and whether
 * a run reads messages while it works. `provider` is the one in use and `crew` lists every connected one that agents of a team can run on.
 * `programs` is how many of these agents fit on the server at once, where they are programs that run there.
 */
export function loadModels() {

    return call('agent.models', ModelsZod, {
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
    });
}

/** The team this person saved. Without `agents` there never was one. */
export function loadTeam() {

    return call('team.get', SavedTeamZod, { cache: 'no-store', signal: AbortSignal.timeout(15000) }).catch(() => {

        throw new ChatError('Could not load your team. Try again.');
    });
}

/** Replaces the saved team and returns it as it was kept. */
export async function saveTeam(agents: readonly TeamAgent[]) {

    const saved = await call('team.save', SavedTeamZod, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agents }),
        signal: AbortSignal.timeout(15000),
    }).catch(() => {

        throw new ChatError('Could not save your team. Try again.');
    });

    return saved.agents ?? [];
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
        body: JSON.stringify({
            designId: input.designId,
            clientMessageId: input.clientMessageId,
            message: input.message,
            model: input.model,
            team: input.team,
            agents: input.agents,
        }),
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
