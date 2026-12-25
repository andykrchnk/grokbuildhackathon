import { realpath } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

import Anthropic from '@anthropic-ai/sdk';

import type { AgentEvent, AgentModel, AgentRequest } from '@repo/types';

import { CUT_OFF, STEP_LIMIT, designNow, equip, leadWith, notesAfter, openingMessage, runFileTool, systemPrompt, useTool, writingStatus, type ToolAnswer } from './files.ts';
import { AgentError, type AgentProvider, type AskInput, type HostTool, type RunOptions } from './index.ts';

type ClaudeOptions = {
    apiKey: string;
    model?: string;
    effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
    /** Address of a gateway to use instead of the API of Anthropic. */
    baseUrl?: string;
    /** HTTP transport; tests pass a fake. */
    fetch?: typeof globalThis.fetch;
    /** Silence after which one answer is given up and asked for again. */
    stallMs?: number;
    /** Wait before the first retry; it doubles each time. */
    retryMs?: number;
    maxTurns?: number;
};

/** What a tool call gives Claude to read. */
function contentOf({ text, image }: ToolAnswer): Anthropic.Beta.BetaToolResultBlockParam['content'] {

    if (!image) return text;

    return [
        ...(text ? [{ type: 'text' as const, text }] : []),
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from(image).toString('base64') } },
    ];
}

async function runTool(root: string, name: string, input: unknown, readOnly: boolean) {

    return contentOf(await runFileTool(root, name, input, readOnly));
}

/** What the model switch offers; the provider's default goes first. */
export const claudeModels: readonly AgentModel[] = [
    { id: 'claude-opus-5-6', label: 'Opus 5.6', detail: 'New designs and most changes', recommended: true },
    { id: 'claude-fable-5-2', label: 'Fable 5.2', detail: 'The hardest problems', highUsage: true },
    { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6', detail: 'Quick edits and small fixes' },
];

/** Rewriting a prompt is a short text task, so it never needs the design model. */
const QUICK_MODEL = 'claude-sonnet-5-6';

const TITLES_BETA = 'thinking-display-titles-2026-12-01';

// Haiku is not offered, but a deployment may still configure it as the default. It has no
// server-side refusal fallback, so its requests leave the fallback beta out.
function fallbackFor(model: string) {

    return model.startsWith('claude-haiku-') ? { betas: [TITLES_BETA] } : { betas: [TITLES_BETA, 'server-side-fallback-2026-07-01'], fallbacks: 'default' as const };
}

// What the stream shows while no reply text exists yet: the titles Claude gives its thinking,
// and the file it is writing, whose content can take a minute to arrive.
function statusOf(event: Anthropic.Beta.BetaRawMessageStreamEvent) {

    if (event.type === 'content_block_delta' && event.delta.type === 'thinking_delta') {

        const message = event.delta.thinking.trim().slice(0, 200);

        return message ? { message, kind: 'thought' as const } : undefined;
    }

    if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {

        const message = writingStatus[event.content_block.name];

        return message ? { message, kind: 'status' as const } : undefined;
    }
}

const RETRIABLE = new Set(['overloaded_error', 'api_error', 'rate_limit_error', 'timeout_error']);

const MAX_ATTEMPTS = 5;

// The codes of a spending limit. Waiting never helps with one.
const SPENT = new Set(['enforced_spend_limit_reached', 'contract_spend_limit_reached', 'linked_organization_spend_limit_reached']);

// An error inside a stream carries the stream's status 200 or none, so its type decides.
// Anything that is not an API answer at all is a dropped connection.
function isRetriable(error: unknown) {

    if (error instanceof Anthropic.APIUserAbortError || !(error instanceof Anthropic.APIError)) return true;

    if (error.type === 'billing_error' || SPENT.has(error.errorCode ?? '')) return false;

    if (error.status === undefined || error.status === 200) return !error.type || RETRIABLE.has(error.type);

    return error.status === 408 || error.status === 409 || error.status === 429 || error.status >= 500;
}

const TOO_LONG = 'This conversation is too long for the Claude model. Start a new chat or ask for a smaller change.';

// The key may be the user's own or the server's, so no text says whose it is.
function publicError(error: unknown) {

    if (error instanceof AgentError) return error;

    // Only the timer for a silent answer, or the caller, ends a request early.
    if (error instanceof Anthropic.APIUserAbortError || error instanceof Anthropic.APIConnectionTimeoutError)
        return new AgentError('Claude stopped answering. Try again in a few minutes.', 'timed_out');

    if (!(error instanceof Anthropic.APIError) || error instanceof Anthropic.APIConnectionError)
        return new AgentError('The connection to Claude kept failing. Check the internet connection and try again.', 'unreachable');

    const { status, type, errorCode, message } = error;

    // A spent budget arrives as an invalid request, told apart only by its text.
    if (type === 'billing_error' || status === 402 || SPENT.has(errorCode ?? '') || (status === 400 && /usage limits|credit balance/i.test(message)))
        return new AgentError('The Claude API budget is used up. Raise the limit or add credit in the Claude Console, then continue.', 'no_credit');

    if (type === 'authentication_error' || type === 'permission_error' || status === 401 || status === 403)
        return new AgentError('Claude refused the API key. Check in the Claude Console that it is active and may use this model, or create a new one.', 'key_refused');

    if (type === 'not_found_error' || status === 404) return new AgentError('Claude does not offer this model to the API key. Choose another model.', 'model_unavailable');

    if (status === 413 || (status === 400 && /prompt is too long|context window/i.test(message))) return new AgentError(TOO_LONG, 'context_too_long');

    if (type === 'rate_limit_error' || status === 429) return new AgentError('The Claude usage limit is reached. Try again later.', 'rate_limited');

    if (type === 'overloaded_error' || status === 529) return new AgentError('Claude is overloaded right now. Try again in a few minutes.', 'provider_failed');

    if (isRetriable(error)) return new AgentError('Claude has a problem right now. Try again in a few minutes.', 'provider_failed');

    return new AgentError('Claude could not process the request' + (status ? ' (HTTP ' + status + ')' : '') + '. Try again or choose another model.', 'provider_failed');
}

function create({
    apiKey,
    model = 'claude-opus-5-6',
    effort = 'medium',
    baseUrl = 'https://api.anthropic.com',
    stallMs = 300_000,
    retryMs = 2000,
    maxTurns = 90,
    fetch,
}: ClaudeOptions): AgentProvider {

    // Without an address the client takes one from the environment, and a user's own key would go there.
    const client = new Anthropic({ apiKey, baseURL: baseUrl, fetch });

    const models = leadWith(model, claudeModels);

    const active = new Map<string, AbortController>();

    const pick = (requested: string | undefined) => (requested && (requested === QUICK_MODEL || models.some((option) => option.id === requested)) ? requested : model);

    type Status = { message: string; kind: 'status' | 'thought' | 'stage' };

    // One answer. A long run meets dropped connections and overloads, and the conversation only
    // grows after an answer is complete, so a failed one is simply asked for again.
    async function* respond(params: Parameters<typeof client.beta.messages.stream>[0], signal: AbortSignal): AsyncGenerator<Status, Anthropic.Beta.BetaMessage> {

        for (let attempt = 1; ; attempt++) {

            const stalled = new AbortController();

            let timer: ReturnType<typeof setTimeout> | undefined;

            const alive = () => {

                clearTimeout(timer);
                timer = setTimeout(() => stalled.abort(), stallMs);
            };

            try {

                alive();

                const stream = client.beta.messages.stream(params, { signal: AbortSignal.any([signal, stalled.signal]) });

                for await (const event of stream) {

                    alive();

                    const status = statusOf(event);

                    if (status) yield status;
                }

                return await stream.finalMessage();
            } catch (error) {

                signal.throwIfAborted();

                if (attempt >= MAX_ATTEMPTS || !isRetriable(error)) throw publicError(error);
            } finally {

                clearTimeout(timer);
            }

            yield { message: 'Lost the connection to Claude. Trying again…', kind: 'stage' };
            await delay(Math.min(30_000, retryMs * 2 ** (attempt - 1)), undefined, { signal });
        }
    }

    async function* run(request: AgentRequest, hostTools: readonly HostTool[] = [], { inbox, standby }: RunOptions = {}): AsyncGenerator<AgentEvent> {

        const { sessionId, experimentId, workspace } = request;

        const chosen = pick(request.model);

        if (active.has(sessionId)) throw new Error('Duplicate Claude session');

        const controller = new AbortController();

        active.set(sessionId, controller);

        const base = () => ({ sessionId, experimentId, eventId: crypto.randomUUID(), timestamp: new Date().toISOString() });

        try {

            const root = await realpath(workspace);

            const { definitions, lent, readOnly } = equip(request, hostTools);

            const tools: Anthropic.Beta.BetaToolUnion[] = definitions.map(({ name, description, inputSchema }) => ({
                name,
                description,
                input_schema: inputSchema,
                eager_input_streaming: true,
            }));

            const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: [{ type: 'text', text: openingMessage(request) + (await designNow(root, request)) }] }];

            let cutOff = 0;

            // An answer after a rest is a new paragraph of the reply, not the end of the last one.
            let resumed = false;

            yield { ...base(), type: 'agent.started' };

            for (let turn = 0; ; turn++) {

                // The files on disk are judged after the run, so running out of turns is not a failure.
                if (turn >= maxTurns) {

                    yield { ...base(), type: 'agent.progress', kind: 'stage', message: STEP_LIMIT };

                    return;
                }

                const answer = respond(
                    {
                        model: chosen,
                        max_tokens: 128_000,
                        ...fallbackFor(chosen),
                        thinking: { type: 'adaptive', display: 'titles' },
                        output_config: { effort },
                        cache_control: { type: 'ephemeral' },
                        system: systemPrompt(request, lent),
                        tools,
                        messages,
                    },
                    controller.signal,
                );

                let step = await answer.next();

                while (!step.done) {

                    yield { ...base(), type: 'agent.progress', ...step.value };
                    step = await answer.next();
                }

                const response = step.value;

                if (response.stop_reason === 'refusal') throw new AgentError('Claude declined this request.');

                if (response.stop_reason === 'model_context_window_exceeded') throw new AgentError(TOO_LONG, 'context_too_long');

                if (response.stop_reason === 'max_tokens') {

                    if (++cutOff > 2) throw new AgentError('Claude’s answers were too long to finish. Ask for a smaller change.');

                    const last = messages[messages.length - 1];

                    if (last && Array.isArray(last.content)) last.content.push({ type: 'text', text: CUT_OFF });
                    continue;
                }

                // An answer without content must not become an empty message.
                if (response.content.length) messages.push({ role: 'assistant', content: response.content });

                // Forward only visible text; never raw tool arguments or outputs.
                for (const block of response.content) {

                    if (block.type !== 'text' || !block.text.trim()) continue;
                    yield { ...base(), type: 'agent.message', message: (resumed ? '\n\n' : '') + block.text };
                    resumed = false;
                }

                const calls = response.content.filter((block): block is Anthropic.Beta.BetaToolUseBlock => block.type === 'tool_use');

                if (response.stop_reason !== 'tool_use' || !calls.length) {

                    const more = await standby?.(controller.signal);

                    controller.signal.throwIfAborted();

                    if (!more) return;
                    messages.push({ role: 'user', content: [{ type: 'text', text: more }] });
                    resumed = true;
                    continue;
                }

                resumed = false;

                const results: (Anthropic.Beta.BetaToolResultBlockParam | Anthropic.Beta.BetaTextBlockParam)[] = [];

                for (const call of calls) {

                    const answer = yield* useTool(call, { root, readOnly, lent, base, signal: controller.signal });

                    results.push({ type: 'tool_result', tool_use_id: call.id, content: contentOf(answer), is_error: answer.isError || undefined });
                }

                for (const text of notesAfter(maxTurns - turn - 1, inbox)) results.push({ type: 'text', text });

                messages.push({ role: 'user', content: results });
            }
        } finally {

            active.delete(sessionId);
        }
    }

    async function ask({ system, message, model: requested, effort = 'low', maxTokens = 2000, schema, image, signal }: AskInput) {

        const chosen = pick(requested);

        const response = await client.beta.messages
            .create(
                {
                    model: chosen,
                    max_tokens: maxTokens,
                    ...(chosen.startsWith('claude-haiku-') ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }),
                    output_config: { effort, ...(schema ? { format: { type: 'json_schema' as const, schema } } : {}) },
                    system,
                    messages: [
                        {
                            role: 'user',
                            content: [
                                ...(image
                                    ? [
                                          {
                                              type: 'image' as const,
                                              source: { type: 'base64' as const, media_type: 'image/png' as const, data: Buffer.from(image).toString('base64') },
                                          },
                                      ]
                                    : []),
                                { type: 'text', text: message },
                            ],
                        },
                    ],
                },
                { signal, maxRetries: 1 },
            )
            .catch((error: unknown) => {

                throw publicError(error);
            });

        if (response.stop_reason !== 'end_turn') throw new AgentError('Claude did not finish its answer.', 'provider_failed');

        return response.content
            .map((block) => (block.type === 'text' ? block.text : ''))
            .join('')
            .trim();
    }

    /** Proves with one short answer that the key and the chosen model work. */
    async function probe(signal?: AbortSignal) {

        await ask({ system: 'This tests a connection.', message: 'Answer with the word OK.', maxTokens: 1000, signal });
    }

    async function cancel(sessionId: string) {

        active.get(sessionId)?.abort();
    }

    return { hostTools: true, models, quickModel: QUICK_MODEL, run, ask, probe, cancel };
}

export const $$claude = { create, runTool } as const;
