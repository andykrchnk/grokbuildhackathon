import { setTimeout as delay } from 'node:timers/promises';
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';

import type { AgentEvent, AgentModel, AgentRequest } from '@repo/types';

import { AgentError, type AgentProvider, type AskInput, type HostTool, type RunOptions } from './index.ts';

type ClaudeOptions = {
    apiKey: string;
    model?: string;
    effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
    /** HTTP transport; tests pass a fake. */
    fetch?: typeof globalThis.fetch;
    /** Silence after which one answer is given up and asked for again. */
    stallMs?: number;
    /** Wait before the first retry; it doubles each time. */
    retryMs?: number;
    maxTurns?: number;
};

const MAX_FILE_BYTES = 512 * 1024;

const ReadInputZod = z.object({ path: z.string().min(1) }).strict();

const WriteInputZod = z.object({ path: z.string().min(1), content: z.string() }).strict();

const EditInputZod = z.object({ path: z.string().min(1), old_string: z.string().min(1), new_string: z.string() }).strict();

const pathProperty = { type: 'string', description: 'File path relative to the design workspace, for example design.ts' } as const;

const READ_TOOL = {
    name: 'Read',
    description: 'Read a file from the design workspace. PNG files are returned as images.',
    input_schema: { type: 'object', properties: { path: pathProperty }, required: ['path'], additionalProperties: false },
    eager_input_streaming: true,
} as const;

const WRITE_TOOL = {
    name: 'Write',
    description: 'Create or replace a file in the design workspace with the given content.',
    input_schema: {
        type: 'object',
        properties: { path: pathProperty, content: { type: 'string', description: 'The complete new file content' } },
        required: ['path', 'content'],
        additionalProperties: false,
    },
    eager_input_streaming: true,
} as const;

const EDIT_TOOL = {
    name: 'Edit',
    description: 'Replace one exact, unique occurrence of old_string with new_string in a workspace file.',
    input_schema: {
        type: 'object',
        properties: { path: pathProperty, old_string: { type: 'string' }, new_string: { type: 'string' } },
        required: ['path', 'old_string', 'new_string'],
        additionalProperties: false,
    },
    eager_input_streaming: true,
} as const;

class ToolError extends Error {}

// Resolves a model-supplied path inside the workspace and refuses anything outside it.
function resolveInside(root: string, path: string) {

    const target = resolve(root, path);

    const rel = relative(root, target);

    if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new ToolError('Path must stay inside the design workspace');

    return target;
}

// The lexical check above cannot see links, so the real folder must also sit inside the real
// workspace and the file itself must be a regular file, not a link or a device.
async function openInside(root: string, path: string) {

    const target = resolveInside(root, path);

    const base = await realpath(root);

    const folder = await realpath(dirname(target)).catch(() => {

        throw new ToolError('Folder not found: ' + path);
    });

    if (folder !== base && !folder.startsWith(base + sep)) throw new ToolError('Path must stay inside the design workspace');

    const real = join(folder, basename(target));

    const info = await lstat(real).catch(() => undefined);

    if (info && !info.isFile()) throw new ToolError('Not a regular file: ' + path);

    return { target: real, size: info?.size };
}

async function runTool(root: string, name: string, input: unknown, readOnly: boolean): Promise<Anthropic.Beta.BetaToolResultBlockParam['content']> {

    if (name === 'Read') {

        const { path } = ReadInputZod.parse(input);

        const { target, size } = await openInside(root, path);

        if (size === undefined) throw new ToolError('File not found: ' + path);

        if (size > MAX_FILE_BYTES) throw new ToolError('File is too large to read');

        const data = await readFile(target).catch(() => {

            throw new ToolError('File not found: ' + path);
        });

        if (extname(target).toLowerCase() === '.png') return [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: data.toString('base64') } }];

        return data.toString('utf8');
    }

    if (readOnly) throw new ToolError('This session may only read files');

    if (name === 'Write') {

        const { path, content } = WriteInputZod.parse(input);

        if (Buffer.byteLength(content) > MAX_FILE_BYTES) throw new ToolError('Content is too large');
        await writeFile((await openInside(root, path)).target, content);

        return 'Wrote ' + path;
    }

    if (name === 'Edit') {

        const { path, old_string, new_string } = EditInputZod.parse(input);

        const { target, size } = await openInside(root, path);

        if (size === undefined) throw new ToolError('File not found: ' + path);

        if (size > MAX_FILE_BYTES) throw new ToolError('File is too large to edit');

        const current = await readFile(target, 'utf8').catch(() => {

            throw new ToolError('File not found: ' + path);
        });

        const first = current.indexOf(old_string);

        if (first < 0) throw new ToolError('old_string was not found');

        if (current.indexOf(old_string, first + old_string.length) >= 0) throw new ToolError('old_string is not unique; include more context');
        await writeFile(target, current.slice(0, first) + new_string + current.slice(first + old_string.length));

        return 'Edited ' + path;
    }

    throw new ToolError('Unknown tool ' + name);
}

function systemPrompt(request: AgentRequest) {

    const { instructions, role, visualReview } = request;

    if (role && role !== 'observer') return instructions;

    if (role === 'observer') return instructions + ' Read preview.png first.';

    return (
        instructions +
        (visualReview
            ? ' First use Read on preview.png to see the rendered design. Only edit design.ts and assembly.json.'
            : ' Use the Write tool directly for edits. Use the requested sketch files if instructed. Final source files are design.ts and assembly.json.') +
        ' All paths are relative to the design workspace.'
    );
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

const writingStatus: Record<string, string> = {
    Write: 'Writing the design files…',
    Edit: 'Editing the design files…',
    apply_edits: 'Preparing a change…',
    delegate: 'Planning the work for specialists…',
};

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

const lines = (text: string) => text.split('\n').length;

// One line about a file tool for the activity log: the file's name and how much changed,
// never the content.
function describeFileTool(name: string, input: unknown) {

    const { path, content, old_string, new_string } = (input ?? {}) as Record<string, unknown>;

    const file = typeof path === 'string' ? basename(path).slice(0, 80) : 'a file';

    if (name === 'Read') return { label: 'Read ' + file };

    if (name === 'Write') return { label: 'Wrote ' + file, detail: typeof content === 'string' ? lines(content) + ' lines' : undefined };

    return {
        label: 'Edited ' + file,
        detail: typeof old_string === 'string' && typeof new_string === 'string' ? '−' + lines(old_string) + ' +' + lines(new_string) + ' lines' : undefined,
    };
}

const RETRIABLE = new Set(['overloaded_error', 'api_error', 'rate_limit_error', 'timeout_error']);

const MAX_ATTEMPTS = 5;

// An error inside a stream carries the stream's status 200 or none, so its type decides.
// Anything that is not an API answer at all is a dropped connection.
function isRetriable(error: unknown) {

    if (error instanceof Anthropic.APIUserAbortError || !(error instanceof Anthropic.APIError)) return true;

    if (error.errorCode === 'enforced_spend_limit_reached') return false;

    if (error.status === undefined || error.status === 200) return !error.type || RETRIABLE.has(error.type);

    return error.status === 408 || error.status === 409 || error.status === 429 || error.status >= 500;
}

function publicError(error: unknown) {

    if (error instanceof AgentError || !(error instanceof Anthropic.APIError)) return error;

    // A spent budget arrives as an invalid request, told apart only by its text.
    if (error.errorCode === 'enforced_spend_limit_reached' || (error.status === 400 && /usage limits|credit balance/i.test(error.message)))
        return new AgentError('The Claude API budget is used up. Raise the limit or add credit in the Claude Console, then continue.');

    if (error.status === 401 || error.status === 403) return new AgentError('Claude refused the server’s API key. Check the key and its credit.');

    if (error.status === 429) return new AgentError('The Claude usage limit is reached. Try again later.');

    if (error.type === 'overloaded_error' || error.status === 529) return new AgentError('Claude is overloaded right now. Try again in a few minutes.');

    if (isRetriable(error)) return new AgentError('The connection to Claude kept failing. Try again in a few minutes.');

    return error;
}

const CUT_OFF =
    'Your previous answer reached the output limit and was discarded. Nothing in it ran. Continue in smaller steps: write one part or helper at a time with short edits.';

function create({ apiKey, model = 'claude-opus-5-6', effort = 'medium', stallMs = 300_000, retryMs = 2000, maxTurns = 90, fetch }: ClaudeOptions): AgentProvider {

    const client = new Anthropic({ apiKey, fetch });

    // A configured model outside the list still leads it, so the switch shows what runs by default.
    const models = [...(claudeModels.find((option) => option.id === model) ? [] : [{ id: model, label: model, detail: 'Configured default' }]), ...claudeModels].sort(
        (a, b) => Number(b.id === model) - Number(a.id === model),
    );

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

        const { sessionId, experimentId, workspace, task, previousIterations, message, role } = request;

        const chosen = pick(request.model);

        if (active.has(sessionId)) throw new Error('Duplicate Claude session');

        const controller = new AbortController();

        active.set(sessionId, controller);

        const base = () => ({ sessionId, experimentId, eventId: crypto.randomUUID(), timestamp: new Date().toISOString() });

        try {

            const root = await realpath(workspace);

            const readOnly = role !== undefined;

            // Planner, observer and repair never get engineering tools. A specialist gets only
            // those: its changes go through the host, which keeps the shared files building.
            const lent = readOnly && role !== 'specialist' ? [] : hostTools;

            const tools: Anthropic.Beta.BetaToolUnion[] = [
                ...(readOnly ? [READ_TOOL] : [READ_TOOL, WRITE_TOOL, EDIT_TOOL]),
                ...lent.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.inputSchema, eager_input_streaming: true })),
            ];

            const messages: Anthropic.Beta.BetaMessageParam[] = [
                {
                    role: 'user',
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({
                                task,
                                message: message === task.requirements ? undefined : message,
                                previousIterations: previousIterations.length ? previousIterations : undefined,
                            }),
                        },
                    ],
                },
            ];

            let cutOff = 0;

            // An answer after a rest is a new paragraph of the reply, not the end of the last one.
            let resumed = false;

            yield { ...base(), type: 'agent.started' };

            for (let turn = 0; ; turn++) {

                // The files on disk are judged after the run, so running out of turns is not a failure.
                if (turn >= maxTurns) {

                    yield { ...base(), type: 'agent.progress', kind: 'stage', message: 'Reached the step limit of one run' };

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
                        system: systemPrompt(request),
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

                    const event = { callId: crypto.randomUUID(), tool: call.name };

                    const host = lent.find((tool) => tool.name === call.name);

                    const file = host ? undefined : describeFileTool(call.name, call.input);

                    yield { ...base(), ...event, type: 'agent.tool.started', label: (host ? host.label?.(call.input) : file?.label)?.slice(0, 400) };

                    try {

                        if (host) {

                            const result = await host.run(call.input, controller.signal);

                            const content: Anthropic.Beta.BetaToolResultBlockParam['content'] = [{ type: 'text', text: result.text || 'Done' }];

                            if (result.image)
                                content.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from(result.image).toString('base64') } });

                            results.push({ type: 'tool_result', tool_use_id: call.id, content, is_error: result.isError || undefined });
                            yield { ...base(), ...event, type: 'agent.tool.completed', success: !result.isError, detail: result.detail?.slice(0, 400) };
                            continue;
                        }

                        results.push({ type: 'tool_result', tool_use_id: call.id, content: await runTool(root, call.name, call.input, readOnly) });
                        yield { ...base(), ...event, type: 'agent.tool.completed', success: true, detail: file?.detail };
                    } catch (error) {

                        controller.signal.throwIfAborted();

                        const reason =
                            error instanceof ToolError ? error.message : error instanceof z.ZodError ? 'INVALID_JSON: input does not match the tool schema' : 'Tool failed';

                        results.push({ type: 'tool_result', tool_use_id: call.id, content: reason, is_error: true });
                        yield { ...base(), ...event, type: 'agent.tool.completed', success: false, detail: error instanceof ToolError ? error.message.slice(0, 400) : undefined };
                    }
                }

                const left = maxTurns - turn - 1;

                const notes = [
                    // Without another round nobody would read it, so it must not count as read.
                    left ? inbox?.() : undefined,
                    left === 6 ? 'You have ' + left + ' rounds of tool calls left. Bring the design to a state that builds, check it and finish.' : undefined,
                ];

                for (const text of notes) if (text) results.push({ type: 'text', text });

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

        if (response.stop_reason !== 'end_turn') throw new AgentError('Claude did not finish its answer.');

        return response.content
            .map((block) => (block.type === 'text' ? block.text : ''))
            .join('')
            .trim();
    }

    async function cancel(sessionId: string) {

        active.get(sessionId)?.abort();
    }

    return { hostTools: true, models, quickModel: QUICK_MODEL, run, ask, cancel };
}

export const $$claude = { create, runTool } as const;
