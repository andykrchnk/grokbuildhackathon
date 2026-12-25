import { realpath } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

import { ModelIdZod, type AgentEvent, type AgentModel, type AgentProblemCode, type AgentRequest } from '@repo/types';

import { CUT_OFF, STEP_LIMIT, designNow, equip, leadWith, notesAfter, openingMessage, systemPrompt, useTool, writingStatus, type ToolDefinition } from './files.ts';
import { AgentError, type AgentProvider, type AskInput, type HostTool, type RunOptions } from './index.ts';

export type OpenAiOptions = {
    /** The provider's name in messages to the user, such as `Grok` or `OpenAI`. */
    name: string;
    /** `name` is no company but describes the user's own server, such as Your model server. Its messages speak of it that way, and it may have no list of models. */
    isOwnServer?: boolean;
    /** API root without a trailing slash, such as https://api.openai.com/v1. */
    baseUrl: string;
    /** Servers on the user's own computer may need none. */
    apiKey?: string;
    /** `responses` for POST /responses, `chat` for POST /chat/completions. */
    wire: 'responses' | 'chat';
    model: string;
    /** What the model switch offers; the chosen model is added when it is missing. */
    models?: readonly AgentModel[];
    /** Model for short text tasks; absent means the chosen one. */
    quickModel?: string;
    effort?: 'low' | 'medium' | 'high';
    /** HTTP transport; tests pass a fake. */
    fetch?: typeof globalThis.fetch;
    stallMs?: number;
    retryMs?: number;
    maxTurns?: number;
};

type Json = Record<string, unknown>;

const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

const listOf = (value: unknown) => (Array.isArray(value) ? value.filter(isJson) : []);

const textOf = (value: unknown) => (typeof value === 'string' ? value : '');

// ---------------------------------------------------------------------------------------------
// The conversation

/** A PNG in base64 and the call it came from. */
interface Picture {
    png: string;
    from: string;
}

/** What the host tells the model: the results of its calls, then texts and pictures. */
interface HostTurn {
    results: { id: string; text: string }[];
    parts: (string | Picture)[];
}

/** What the model answered, exactly as its API sent it: reasoning and signatures only count when they come back unchanged. */
interface ModelTurn {
    items: Json[];
}

type Turn = HostTurn | ModelTurn;

const isHost = (turn: Turn | undefined): turn is HostTurn => turn !== undefined && 'parts' in turn;

/** Adds to what the model reads next. Two messages of the user in a row are too much for some small servers. */
function say(turns: Turn[], text: string) {

    const last = turns.at(-1);

    if (isHost(last)) last.parts.push(text);
    else turns.push({ results: [], parts: [text] });
}

const BLIND = 'This model cannot see images, so every image was left out. Go on with files, measurements and other text results instead.';

const EMPTY = 'Your previous answer was empty. Go on with the next tool call, or finish with a short reply.';

/** Takes the pictures out of a conversation whose model rejects them, and tells it so once. */
function hidePictures(turns: Turn[]) {

    let hidden = false;

    for (const turn of turns) {

        if (!isHost(turn) || turn.parts.every((part) => typeof part === 'string')) continue;
        turn.parts = turn.parts.filter((part) => typeof part === 'string');
        hidden = true;
    }

    if (hidden && !turns.some((turn) => isHost(turn) && turn.parts.includes(BLIND))) say(turns, BLIND);
}

// ---------------------------------------------------------------------------------------------
// Requests and answers on both wires

/** Parts of a request that a model or a small server may refuse although it works without them. */
type Extra = 'images' | 'summary' | 'encrypted' | 'effort' | 'format' | 'stream' | 'schemas';

/** How such a refusal sounds, the most specific one first. */
const EXTRAS: readonly [Extra, RegExp][] = [
    ['images', /image|vision|multi-?modal/i],
    ['summary', /summar(y|ies)/i],
    ['encrypted', /encrypted/i],
    ['effort', /reasoning|effort|thinking/i],
    ['format', /response_format|text\.format|json_schema|structured output|schema/i],
    ['stream', /to stream|streaming|\bstream\b/i],
    ['schemas', /schema|function_?declarations|additionalProperties|proto field|invalid json payload/i],
];

interface Prompt {
    model: string;
    system: string;
    turns: Turn[];
    tools?: readonly ToolDefinition[];
    effort?: OpenAiOptions['effort'];
    /** JSON Schema the answer must follow. */
    schema?: Json;
    maxTokens?: number;
    /** Set for a conversation: keeps its reasoning between the turns and its prefix in the cache. */
    session?: string;
}

interface Call {
    id: string;
    name: string;
    /** JSON as the model wrote it, which may be broken. */
    arguments: string;
}

interface Reply {
    /** What the next request sends back. */
    items: Json[];
    /** Visible texts, in order. */
    texts: string[];
    calls: Call[];
    end: 'complete' | 'cut' | 'refused';
}

type Status = { message: string; kind: 'status' | 'thought' | 'stage' };

interface Reader {
    /** Takes one event of the stream and says what people can read about it. */
    take(event: Json): Status | undefined;
    /** Nothing that comes after this matters. */
    isDone(): boolean;
    /** The whole answer, or nothing when the stream broke off before its end. */
    reply(): Reply | undefined;
}

interface Wire {
    path: string;
    body(prompt: Prompt, extras: ReadonlySet<Extra>): Json;
    /** An answer that came in one piece, as an event of the stream. */
    whole(answer: Json): Json;
    read(): Reader;
}

/** The end of a chat stream, as an event. */
const DONE = '[DONE]';

const dataUrl = (png: string) => 'data:image/png;base64,' + png;

const caption = ({ from }: Picture) => 'Image returned by ' + from + ':';

function writing(name: unknown): Status | undefined {

    const message = writingStatus[textOf(name)];

    return message ? { message, kind: 'status' } : undefined;
}

function readArguments(text: string): { input: unknown; unreadable?: boolean } {

    // A tool without arguments is often called with nothing or with null.
    if (!text.trim()) return { input: {} };

    try {

        return { input: JSON.parse(text) ?? {} };
    } catch {

        return { input: undefined, unreadable: true };
    }
}

// Several servers parse the arguments of earlier calls and refuse the whole conversation when they are broken.
const replayable = (text: string) => (!text.trim() || readArguments(text).unreadable ? '{}' : text);

const COMBINATIONS = ['anyOf', 'oneOf', 'allOf'] as const;

/** The subset of JSON Schema that every server knows. The host checks the arguments against the whole one anyway. */
function plainSchema(schema: unknown): Json {

    if (!isJson(schema)) return {};

    const { type, description, enum: options, const: only, properties, required, items } = schema;

    const choices = COMBINATIONS.flatMap((key) => listOf(schema[key]));

    const kind = Array.isArray(type) ? type.find((name) => name !== 'null') : type;

    return {
        ...(kind ? { type: kind } : {}),
        ...(description ? { description } : {}),
        ...(options ? { enum: options } : only === undefined ? {} : { enum: [only] }),
        ...(isJson(properties) ? { properties: Object.fromEntries(Object.entries(properties).map(([name, value]) => [name, plainSchema(value)])) } : {}),
        ...(required ? { required } : {}),
        ...(items ? { items: plainSchema(items) } : {}),
        ...(choices.length ? { anyOf: choices.map(plainSchema) } : {}),
    };
}

/** The tools as both wires describe a function. */
function functionsOf({ tools = [] }: Prompt, extras: ReadonlySet<Extra>) {

    return tools.map(({ name, description, inputSchema }) => ({ name, description, parameters: extras.has('schemas') ? inputSchema : plainSchema(inputSchema) }));
}

/** The instructions. A schema that the server cannot enforce becomes a part of them. */
function systemOf({ system, schema }: Prompt, extras: ReadonlySet<Extra>) {

    if (!schema || extras.has('format')) return system;

    return system + '\n\nAnswer only with JSON that follows this JSON Schema, without any other text:\n' + JSON.stringify(schema);
}

/** POST /responses, as Grok, OpenAI and OpenRouter speak it. Nothing is stored there, so every request carries the whole conversation. */
const responsesWire: Wire = {
    path: '/responses',
    body(prompt, extras) {

        const { model, turns, effort, schema, maxTokens, session } = prompt;

        const tools = functionsOf(prompt, extras);

        // Not every provider reads the `instructions` field, but all read a system message.
        const input: Json[] = [{ type: 'message', role: 'system', content: [{ type: 'input_text', text: systemOf(prompt, extras) }] }];

        for (const turn of turns) {

            if (!isHost(turn)) {

                input.push(...turn.items);
                continue;
            }

            for (const { id, text } of turn.results) input.push({ type: 'function_call_output', call_id: id, output: text });

            const content = turn.parts.flatMap((part): Json[] =>
                typeof part === 'string'
                    ? [{ type: 'input_text', text: part }]
                    : [
                          { type: 'input_text', text: caption(part) },
                          { type: 'input_image', image_url: dataUrl(part.png), detail: 'auto' },
                      ],
            );

            if (content.length) input.push({ type: 'message', role: 'user', content });
        }

        const reasoning = { ...(effort && extras.has('effort') ? { effort } : {}), ...(extras.has('summary') ? { summary: 'auto' } : {}) };

        return {
            model,
            input,
            store: false,
            ...(extras.has('stream') ? { stream: true } : {}),
            // Optional fields make a schema unfit for the strict mode, which is otherwise the default.
            ...(tools.length ? { tools: tools.map((tool) => ({ type: 'function', ...tool, strict: false })) } : {}),
            ...(Object.keys(reasoning).length ? { reasoning } : {}),
            ...(extras.has('encrypted') ? { include: ['reasoning.encrypted_content'] } : {}),
            ...(schema && extras.has('format') ? { text: { format: { type: 'json_schema', name: 'answer', schema, strict: true } } } : {}),
            ...(maxTokens ? { max_output_tokens: maxTokens } : {}),
            ...(session ? { prompt_cache_key: session.slice(0, 64) } : {}),
        };
    },
    whole: (answer) => ({ type: 'response.' + (textOf(answer.status) || 'completed'), response: answer }),
    read() {

        const finished: Json[] = [];

        let final: Json | undefined;

        let summary = '';

        let titled = false;

        return {
            take(event) {

                const item = isJson(event.item) ? event.item : undefined;

                switch (event.type) {
                    case 'response.output_item.added':
                        return item?.type === 'function_call' ? writing(item.name) : undefined;
                    case 'response.output_item.done':
                        if (item) finished[typeof event.output_index === 'number' ? event.output_index : finished.length] = item;

                        return undefined;
                    case 'response.reasoning_summary_part.added':
                        summary = '';
                        titled = false;

                        return undefined;
                    case 'response.reasoning_summary_text.delta': {

                        // Only the bold title of a summary, which says in a few words what the model thinks about.
                        summary += textOf(event.delta);

                        const title = titled ? undefined : /^\s*\*\*([^*]+)\*\*/.exec(summary)?.[1]?.trim();

                        if (!title) return undefined;
                        titled = true;

                        return { message: title.slice(0, 200), kind: 'thought' };
                    }

                    case 'response.completed':
                    case 'response.incomplete':
                        final = isJson(event.response) ? event.response : {};
                }

                return undefined;
            },
            isDone: () => final !== undefined,
            reply() {

                if (!final) return undefined;

                const output = listOf(final.output);

                const calls: Call[] = [];

                const texts: string[] = [];

                let declined = false;

                const items = (output.length ? output : finished.filter(Boolean)).map((item) => {

                    if (item.type === 'message') {

                        const content = listOf(item.content);

                        texts.push(content.map((part) => (part.type === 'output_text' ? textOf(part.text) : '')).join(''));
                        declined ||= content.some((part) => part.type === 'refusal');
                    }

                    if (item.type !== 'function_call') return item;

                    const call = {
                        id: textOf(item.call_id) || textOf(item.id) || 'call_' + crypto.randomUUID(),
                        name: textOf(item.name) || 'unknown',
                        arguments: textOf(item.arguments),
                    };

                    calls.push(call);

                    return { ...item, call_id: call.id, name: call.name, arguments: replayable(call.arguments) };
                });

                const reason = isJson(final.incomplete_details) ? final.incomplete_details.reason : undefined;

                const isCut = final.status === 'incomplete';

                return { items, texts, calls, end: (isCut && reason === 'content_filter') || (declined && !calls.length) ? 'refused' : isCut ? 'cut' : 'complete' };
            },
        };
    },
};

/** Puts one piece of a streamed field onto what came before it. */
function joined(before: unknown, piece: unknown) {

    if (typeof before === 'string' && typeof piece === 'string') return before + piece;

    if (Array.isArray(before) && Array.isArray(piece)) return [...before, ...piece];

    return isJson(before) && isJson(piece) ? { ...before, ...piece } : piece;
}

// Some local servers leave the thinking of a model inside its text.
const spoken = (text: string) => text.replace(/^\s*<think>[\s\S]*?(?:<\/think>\s*|$)/i, '');

/** The visible text of a chat message, whose content is a text or a list of parts. */
const contentText = (content: unknown) =>
    spoken(
        textOf(content) ||
            listOf(content)
                .map((part) => (part.type === 'text' ? textOf(part.text) : ''))
                .join(''),
    );

/** POST /chat/completions, as Gemini and the servers on people's own computers speak it. */
const chatWire: Wire = {
    path: '/chat/completions',
    body(prompt, extras) {

        const { model, turns, effort, schema, maxTokens } = prompt;

        const tools = functionsOf(prompt, extras);

        const messages: Json[] = [{ role: 'system', content: systemOf(prompt, extras) }];

        for (const turn of turns) {

            if (!isHost(turn)) {

                messages.push(...turn.items);
                continue;
            }

            for (const { id, text } of turn.results) messages.push({ role: 'tool', tool_call_id: id, content: text });

            if (!turn.parts.length) continue;

            // Servers without vision often know only a plain text here, never a list of parts.
            const content = turn.parts.every((part) => typeof part === 'string')
                ? turn.parts.join('\n\n')
                : turn.parts.flatMap((part): Json[] =>
                      typeof part === 'string'
                          ? [{ type: 'text', text: part }]
                          : [
                                { type: 'text', text: caption(part) },
                                { type: 'image_url', image_url: { url: dataUrl(part.png) } },
                            ],
                  );

            messages.push({ role: 'user', content });
        }

        return {
            model,
            messages,
            ...(extras.has('stream') ? { stream: true } : {}),
            ...(tools.length ? { tools: tools.map((tool) => ({ type: 'function', function: tool })) } : {}),
            ...(effort && extras.has('effort') ? { reasoning_effort: effort } : {}),
            ...(schema && extras.has('format') ? { response_format: { type: 'json_schema', json_schema: { name: 'answer', schema, strict: true } } } : {}),
            ...(maxTokens ? { max_tokens: maxTokens } : {}),
        };
    },
    whole: (answer) => answer,
    read() {

        // Built from the pieces with every field in them, also the unknown ones, because the
        // provider may want them back: Gemini signs its calls this way.
        let message: Json = { role: 'assistant' };

        const calls: { index: unknown; call: Json; made: { name: string; arguments: string; rest: Json } }[] = [];

        let finish: unknown;

        let done = false;

        function takeCall(piece: Json) {

            const { index, id: givenId, type: _type, function: given, ...unknown } = piece;

            const id = textOf(givenId);

            const { name: givenName, arguments: written, ...rest } = isJson(given) ? given : {};

            const name = textOf(givenName);

            const last = calls.at(-1);

            let entry =
                index === undefined || index === null
                    ? ((id ? calls.findLast(({ call }) => call.id === id) : undefined) ?? (id && name ? undefined : last))
                    : calls.findLast((other) => other.index === index);

            // Some servers give every call the same number or none. A name then starts a new one,
            // unless the server only repeats the name of the call it is still writing.
            if (entry && name && entry.made.name) {

                const isRepeated = id && entry.call.id ? id === entry.call.id : name === entry.made.name && Boolean(readArguments(entry.made.arguments).unreadable);

                if (!isRepeated) entry = undefined;
            }

            const isNew = !entry;

            if (!entry) {

                entry = { index, call: {}, made: { name: '', arguments: '', rest: {} } };
                calls.push(entry);
            }

            if (id && !entry.call.id) entry.call.id = id;

            if (name) entry.made.name = name;

            entry.made.arguments += isJson(written) ? JSON.stringify(written) : textOf(written);
            Object.assign(entry.made.rest, rest);

            for (const [key, value] of Object.entries(unknown)) if (value !== null) entry.call[key] = isJson(value) ? joined(entry.call[key], value) : value;

            return isNew ? writing(name) : undefined;
        }

        return {
            take(event) {

                if (event.type === DONE) {

                    done = true;

                    return undefined;
                }

                const [choice] = listOf(event.choices);

                if (!choice) return undefined;

                finish = choice.finish_reason || finish;

                const piece = isJson(choice.delta) ? choice.delta : isJson(choice.message) ? choice.message : {};

                const { role: _role, tool_calls: given, ...fields } = piece;

                for (const [key, value] of Object.entries(fields)) if (value !== null) message = { ...message, [key]: joined(message[key], value) };

                let status: Status | undefined;

                for (const call of listOf(given)) status = takeCall(call) ?? status;

                return status;
            },
            isDone: () => done,
            reply() {

                // A server that neither gives a reason nor says it is done was cut off.
                if (!finish && !done) return undefined;

                const text = contentText(message.content);

                const made = calls.map(({ call, made }): Call => ({
                    id: textOf(call.id) || 'call_' + crypto.randomUUID(),
                    name: made.name || 'unknown',
                    arguments: made.arguments,
                }));

                const tool_calls = made.map(({ id, name, arguments: written }, index) => ({
                    ...calls[index]!.call,
                    id,
                    type: 'function',
                    function: { ...calls[index]!.made.rest, name, arguments: replayable(written) },
                }));

                return {
                    items: [{ ...message, content: message.content ?? '', ...(tool_calls.length ? { tool_calls } : {}) }],
                    texts: [text],
                    calls: made,
                    end: finish === 'content_filter' || (textOf(message.refusal) && !text && !made.length) ? 'refused' : finish === 'length' ? 'cut' : 'complete',
                };
            },
        };
    },
};

const WIRES = { responses: responsesWire, chat: chatWire } as const;

/** The events of a stream, wherever the network cut it. */
async function* eventsOf(body: ReadableStream<Uint8Array>, signal: AbortSignal, alive: () => void): AsyncGenerator<Json> {

    const reader = body.getReader();

    // A read that waits does not always notice by itself that the request was given up.
    const stop = () => void reader.cancel().catch(() => {});

    signal.addEventListener('abort', stop, { once: true });

    const decoder = new TextDecoder();

    let rest = '';

    let data: string[] = [];

    try {

        for (;;) {

            signal.throwIfAborted();

            const { done, value } = await reader.read();

            signal.throwIfAborted();
            alive();
            rest += done ? decoder.decode() + '\n\n' : decoder.decode(value, { stream: true });

            // A carriage return at the very end may be the first half of a line break.
            const lines = rest.split(/\r\n|\n|\r(?!$)/);

            rest = lines.pop() ?? '';

            for (const line of lines) {

                if (line) {

                    if (line.startsWith('data:')) data.push(line.slice(5));
                    continue;
                }

                const text = data.join('\n').trim();

                data = [];

                if (!text) continue;

                if (text === DONE) {

                    yield { type: DONE };

                    return;
                }

                const [event] = [JSON.parse(text)].flat();

                if (isJson(event)) yield event;
            }

            if (done) return;
        }
    } finally {

        signal.removeEventListener('abort', stop);
        stop();
    }
}

// ---------------------------------------------------------------------------------------------
// Failures

/** A failed request: what the user reads, and what the next try needs to know. */
class RequestError extends Error {
    readonly problem: AgentError;
    /** Whether the same request may work later. */
    readonly isPassing: boolean;
    /** How long the provider asks to wait. */
    readonly waitMs: number;
    /** The provider's own words. They may quote the request, so they are only searched and never shown. */
    readonly clue: string;
    /** The address answered that it has nothing here. */
    readonly isMissing: boolean;

    constructor(message: string, code: AgentProblemCode | undefined, { isPassing = false, waitMs = 0, clue = '', isMissing = false } = {}) {

        super(message);
        this.name = 'RequestError';
        this.problem = new AgentError(message, code);
        this.isPassing = isPassing;
        this.waitMs = waitMs;
        this.clue = clue;
        this.isMissing = isMissing;
    }
}

const CLUE_MAX = 8000;

/** Every text in an error, whatever its shape: an object, a list, a plain text or an answer of another provider inside. */
function textsIn(value: unknown): string[] {

    if (typeof value === 'string') return [value];

    return typeof value === 'object' && value !== null ? Object.values(value).flatMap(textsIn) : [];
}

function parsed(body: string): unknown {

    try {

        return JSON.parse(body);
    } catch {

        return undefined;
    }
}

const REFUSED_CONTENT = /moderation|content[_ ]policy|content[_ ]filter|usage (policy|policies|guidelines)|invalid_prompt|flagged/i;

const REGION = /unsupported_country|country, region|location is not supported|not available in your (country|region)/i;

const TOO_LONG =
    /context_length_exceeded|context (length|window|size)|maximum (context|prompt|input)|prompt is too long|input is too long|input token count|too many (input )?tokens|(request|payload|entity) too large/i;

const NO_CREDIT =
    /insufficient[_ ](quota|credits?|balance|funds)|credit[_ ]balance|spend(ing)?[_ ]limit|usage_limit_exceeded|all available credits|any credits|out of credits|(more|add|purchase|buy)( \w+)? credits|key limit exceeded|payment required|billing_(hard_limit|not_active)|limit: 0\b/i;

const BAD_KEY = /api[-_ ]?key|unauthenticated|unauthorized|authentication|bearer/i;

const NO_TOOLS =
    /(not|no) support (for )?(tool|function)|support (tool use|tools|tool calling|function calling)|(tool|function)[-_ ]?(use|choice|calling|calls?)?s? (is |are )?(not (supported|enabled)|unsupported|requires --)/i;

const NO_MODEL =
    /model_not_found|model[\s\S]{0,300}(not found|does not exist|not exist|not available|unavailable|decommissioned|no longer|not a valid)|not a valid model|(invalid|unknown|no such) model|no endpoints found|no allowed providers|not a chat model|access to (the )?model/i;

const NO_ROUTE = /unexpected endpoint|no route|cannot (get|post) \//i;

const UNITS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 };

/** The wait a provider asks for, in its headers or in words such as `try again in 1m2.5s`. */
function waitIn(headers: Headers | undefined, clue: string) {

    const ms = Number(headers?.get('retry-after-ms') || NaN);

    if (ms >= 0) return ms;

    const after = headers?.get('retry-after');

    if (after) {

        const wait = /^[\d.]+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - Date.now();

        if (wait >= 0) return wait;
    }

    const words = /(?:try again|retry) in ((?:[\d.]+ ?(?:ms|h|m|s) ?)+)/i.exec(clue)?.[1] ?? '';

    return [...words.matchAll(/([\d.]+) ?(ms|h|m|s)/gi)].reduce((sum, [, amount, unit]) => sum + Number(amount) * UNITS[unit!.toLowerCase() as keyof typeof UNITS], 0);
}

/** The status an error inside a stream stands for, whose own status says that all is well. */
function statusWithin(body: unknown) {

    const [first] = [body].flat();

    const error = isJson(first) && isJson(first.error) ? first.error : first;

    if (!isJson(error)) return undefined;

    if (typeof error.code === 'number' && error.code >= 400) return error.code;

    const kind = textOf(error.code) + ' ' + textOf(error.type);

    if (/rate_limit/i.test(kind)) return 429;

    return /invalid|unsupported|not_found/i.test(kind) ? 400 : undefined;
}

const LOCAL = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\]|host\.docker\.internal)|\.(local|localhost|lan)$|^[^.]+$/i;

/** The address of a provider: sends requests there and says what their failures mean. */
function connect({ name, isOwnServer = false, baseUrl, apiKey, fetch = globalThis.fetch }: Pick<OpenAiOptions, 'name' | 'isOwnServer' | 'baseUrl' | 'apiKey' | 'fetch'>) {

    const root = baseUrl.replace(/\/+$/, '');

    const { host, hostname } = new URL(root);

    /** Whoever runs the server can look after it, so that comes before the internet connection. */
    const isTheirs = isOwnServer || LOCAL.test(hostname);

    /** The name inside a sentence. */
    const within = isOwnServer ? name.charAt(0).toLowerCase() + name.slice(1) : name;

    /** Something that is not the API answered, or the API lives at another path. */
    const wrongAddress = (isMissing = false) =>
        new RequestError(
            isTheirs
                ? 'No OpenAI-compatible API answers at ' + host + '. Check the address' + (/\/v\d+$/.test(root) ? '.' : '; most end with /v1.')
                : 'The answer from ' + host + ' did not come from the API of ' + within + '. Check the address and whether a proxy, VPN or firewall is in the way.',
            'unreachable',
            { isMissing },
        );

    const silent = () =>
        new RequestError(
            name + ' did not answer in time. ' + (isTheirs ? 'Try again once the model has loaded, or choose a smaller one.' : 'Try again in a few minutes.'),
            'timed_out',
            { isPassing: true },
        );

    const broken = () =>
        new RequestError(
            'The connection to ' + within + ' broke off. ' + (isTheirs ? 'Check that it is still running and try again.' : 'Check the internet connection and try again.'),
            'unreachable',
            { isPassing: true },
        );

    function unreachable(error: unknown) {

        const code = isJson(error) ? textOf(error.code) : '';

        if (/CERT|SELF_SIGNED|SSL|TLS|SIGNATURE/i.test(code))
            return new RequestError('The secure connection to ' + within + ' at ' + host + ' failed. Check the address and whether a proxy or VPN is in the way.', 'unreachable');

        return new RequestError(
            isTheirs
                ? name + ' does not answer at ' + host + '. Check that it is running and that the address is right.'
                : 'Could not reach ' + within + ' at ' + host + '. Check the internet connection and try again.',
            'unreachable',
            { isPassing: true },
        );
    }

    /** The one place that turns an answer of a provider into words for the user. The answer itself and the key never get into them. */
    function explain({ status, headers, body, model }: { status: number; headers?: Headers; body: string; model?: string }): RequestError {

        const answer = parsed(body);

        const clue = (answer === undefined ? body : textsIn(answer).join('\n')).slice(0, CLUE_MAX);

        const at = status === 200 ? (statusWithin(answer) ?? status) : status;

        const isPage = answer === undefined && (/html/i.test(headers?.get('content-type') ?? '') || /^\s*</.test(body));

        const says = (pattern: RegExp) => !isPage && pattern.test(clue);

        const waitMs = waitIn(headers, clue);

        const fail = (code: AgentProblemCode | undefined, message: string, isPassing = false) => new RequestError(message, code, { isPassing, waitMs, clue });

        const chosen = model ? 'the model ' + model : 'this model';

        const needsKey = () => fail('key_missing', name + ' needs an API key. Add one and try again.');

        if ((at >= 300 && at < 400) || at === 407 || (isPage && at < 500 && at !== 429) || says(NO_ROUTE)) return wrongAddress(at === 404 || at === 405 || says(NO_ROUTE));

        if (says(REGION)) return fail('provider_failed', name + ' does not offer its API in the region of this computer or server. Choose another provider.');

        if (at === 402 || says(NO_CREDIT))
            return fail(
                'no_credit',
                (isOwnServer ? 'Your account at ' + within : 'The ' + name + ' account') +
                    ' has no credit left or reached its spending limit. Add credit or raise the limit there, then try again.',
            );

        if (at === 429)
            return fail(
                'rate_limited',
                name + ' limits how much ' + (apiKey ? 'this key' : 'you') + ' may use, and that limit is reached. Wait a few minutes and try again, or choose another model.',
                // A request larger than the limit itself never gets through.
                !/request too large/i.test(clue),
            );

        if (at === 413 || says(TOO_LONG))
            return fail(
                'context_too_long',
                'This conversation is too long for ' + chosen + '. Start a new chat, ask for a smaller change or choose a model with a larger context.',
            );

        if (at < 500 && says(REFUSED_CONTENT)) return fail(undefined, name + ' declined this request.');

        // An unknown model is a 404 everywhere, and some of those also ask to check the key.
        if (at === 401 || (at < 500 && at !== 404 && says(BAD_KEY)))
            return apiKey ? fail('key_refused', name + ' refused this API key. Check that it is complete and still active, or create a new one.') : needsKey();

        if (says(NO_TOOLS)) return fail('tools_unsupported', noTools(model));

        if (at < 500 && says(NO_MODEL))
            return fail(
                'model_unavailable',
                name + ' does not offer ' + chosen + (isOwnServer ? '. Load it there, or choose another model.' : ' to this account. Choose another model.'),
            );

        if (at === 404 || at === 405) return wrongAddress(true);

        if (at === 403)
            return apiKey ? fail('key_refused', name + ' does not allow this API key to use ' + chosen + '. Check what the key may do, or create a new one.') : needsKey();

        if (at === 408 || at === 504 || at === 522 || at === 524) return fail('timed_out', name + ' took too long to answer. Try again in a few minutes.', true);

        if (at >= 500 || at === 409 || at === 425 || at === 200)
            return fail('provider_failed', name + ' is overloaded or has a problem right now. Try again in a few minutes.', true);

        return fail('provider_failed', name + ' could not process the request (HTTP ' + at + '). Try again or choose another model.');
    }

    /** Sends one request and returns the answer once its status says that all is well. */
    async function send(path: string, { signal, body, model }: { signal: AbortSignal; body?: Json; model?: string }) {

        let response: Response;

        try {

            response = await fetch(root + path, {
                method: body ? 'POST' : 'GET',
                headers: {
                    accept: body?.stream ? 'text/event-stream' : 'application/json',
                    ...(body ? { 'content-type': 'application/json' } : {}),
                    ...(apiKey ? { authorization: 'Bearer ' + apiKey } : {}),
                },
                ...(body ? { body: JSON.stringify(body) } : {}),
                // The key belongs to this address and to no other.
                redirect: 'manual',
                signal,
                // Bun gives up a silent request after five minutes; how long to wait is the caller's decision.
                timeout: false,
            });
        } catch (error) {

            signal.throwIfAborted();
            throw unreachable(error);
        }

        const isPage = /html/i.test(response.headers.get('content-type') ?? '');

        if (response.ok && !isPage) return response;

        const text = await response.text().catch(() => '');

        signal.throwIfAborted();
        throw explain({ status: response.status, headers: response.headers, body: text, model });
    }

    return { host: hostname, within, send, explain, wrongAddress, silent, broken };
}

const noTools = (model: string | undefined) =>
    (model ? 'The model ' + model : 'This model') + ' cannot call tools, which TendonAI needs to build a design. Choose a model with tool support.';

/** The error inside an event of a stream, if it is one. */
function errorIn(event: Json): unknown {

    if (event.type === 'response.failed' || event.type === 'response.cancelled') return { error: (isJson(event.response) && event.response.error) || 'failed' };

    if (event.type === 'error' || event.error) return event;

    const [choice] = listOf(event.choices);

    return choice?.error || choice?.finish_reason === 'error' ? { error: choice.error ?? 'failed' } : undefined;
}

// ---------------------------------------------------------------------------------------------
// The provider

const MAX_ATTEMPTS = 5;

/** A longer wait than this is no short break any more, so the user should know. */
const MAX_WAIT_MS = 120_000;

/** Room for thinking on top of what a short answer may take, because it counts as output here. */
const THINKING_TOKENS = 8000;

const PROBE_TOOL: ToolDefinition = {
    name: 'confirm',
    description: 'Confirms that tool calls work.',
    inputSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
};

function create({
    name,
    isOwnServer,
    baseUrl,
    apiKey,
    wire: wireName,
    model,
    models: offered = [],
    quickModel,
    effort,
    fetch,
    stallMs = 300_000,
    retryMs = 2000,
    maxTurns = 90,
}: OpenAiOptions): AgentProvider {

    const connection = connect({ name, isOwnServer, baseUrl, apiKey, fetch });

    const wire = WIRES[wireName];

    const models = leadWith(model, offered);

    const active = new Map<string, AbortController>();

    // What each model has refused, so only its first request pays for finding out.
    const refused = new Map<string, Set<Extra>>();

    const pick = (requested: string | undefined) => (requested && (requested === quickModel || models.some((option) => option.id === requested)) ? requested : model);

    /** The extras one request uses. */
    function extrasOf({ model, turns, tools, effort, schema, session }: Prompt) {

        const wanted: Record<Extra, unknown> = {
            images: turns.some((turn) => isHost(turn) && turn.parts.some((part) => typeof part !== 'string')),
            summary: session && wireName === 'responses',
            encrypted: session && wireName === 'responses',
            effort,
            format: schema,
            stream: true,
            schemas: tools?.length,
        };

        return new Set(EXTRAS.map(([extra]) => extra).filter((extra) => wanted[extra] && !refused.get(model)?.has(extra)));
    }

    /** The extra a failed request can do without. An overload says nothing about the request, but some servers also break on a picture that way. */
    function refusedExtra({ problem, isPassing, clue }: RequestError, used: ReadonlySet<Extra>) {

        if (problem.code !== 'provider_failed' && problem.code !== 'model_unavailable') return undefined;

        return EXTRAS.find(([extra, pattern]) => used.has(extra) && (!isPassing || extra === 'images') && pattern.test(clue))?.[0];
    }

    // One answer. A long run meets dropped connections and overloads, and the conversation only
    // grows after an answer is complete, so a failed one is simply asked for again.
    async function* respond(prompt: Prompt, signal: AbortSignal, { attempts = MAX_ATTEMPTS, patienceMs = stallMs } = {}): AsyncGenerator<Status, Reply> {

        for (let attempt = 1; ;) {

            if (refused.get(prompt.model)?.has('images')) hidePictures(prompt.turns);

            const extras = extrasOf(prompt);

            const stalled = new AbortController();

            const either = AbortSignal.any([signal, stalled.signal]);

            let timer: ReturnType<typeof setTimeout> | undefined;

            const alive = () => {

                clearTimeout(timer);
                timer = setTimeout(() => stalled.abort(), patienceMs);
            };

            const reader = wire.read();

            let failure: RequestError;

            try {

                alive();

                const response = await connection.send(wire.path, { signal: either, body: wire.body(prompt, extras), model: prompt.model });

                let status: Status = { message: 'Thinking…', kind: 'status' };

                let told = Date.now();

                for await (const event of answered(response, either, alive)) {

                    const error = errorIn(event);

                    if (error) throw connection.explain({ status: 200, body: JSON.stringify(error), model: prompt.model });

                    const news = reader.take(event);

                    if (news?.kind === 'status') status = news;

                    // Long thoughts and long files arrive without news, and whoever waits must not take that for silence.
                    if (news || Date.now() - told > patienceMs / 10) {

                        yield news ?? status;
                        told = Date.now();
                    }

                    if (reader.isDone()) break;
                }

                const reply = reader.reply();

                if (reply) return reply;

                failure = connection.broken();
            } catch (error) {

                signal.throwIfAborted();

                // Some servers say that the answer is complete and then leave the connection open or drop it.
                const reply = error instanceof RequestError ? undefined : reader.reply();

                if (reply) return reply;
                failure = stalled.signal.aborted ? connection.silent() : error instanceof RequestError ? error : connection.broken();
            } finally {

                clearTimeout(timer);
            }

            const extra = refusedExtra(failure, extras);

            if (extra) {

                refused.set(prompt.model, new Set([...(refused.get(prompt.model) ?? []), extra]));
                continue;
            }

            if (attempt >= attempts || !failure.isPassing || failure.waitMs > MAX_WAIT_MS) throw failure.problem;

            const waitMs = Math.max(failure.waitMs, Math.min(30_000, retryMs * 2 ** (attempt - 1)));

            yield {
                message:
                    failure.problem.code === 'rate_limited'
                        ? name + ' asks for a short break. Trying again soon…'
                        : 'Lost the connection to ' + connection.within + '. Trying again…',
                kind: 'stage',
            };
            await delay(waitMs, undefined, { signal });
            attempt++;
        }
    }

    /** The events of an answer. A server that does not stream sends the whole answer as one. */
    async function* answered(response: Response, signal: AbortSignal, alive: () => void): AsyncGenerator<Json> {

        if (!/json/i.test(response.headers.get('content-type') ?? '')) {

            if (response.body) yield* eventsOf(response.body, signal, alive);

            return;
        }

        const [answer] = [await response.json()].flat();

        if (!isJson(answer)) return;

        yield answer.error ? answer : wire.whole(answer);
        yield { type: DONE };
    }

    /** One answer without anybody watching. */
    async function answerTo(prompt: Prompt, signal: AbortSignal, limits: Parameters<typeof respond>[2]) {

        const answer = respond(prompt, signal, limits);

        for (;;) {

            const step = await answer.next();

            if (step.done) return step.value;
        }
    }

    async function* run(request: AgentRequest, hostTools: readonly HostTool[] = [], { inbox, standby }: RunOptions = {}): AsyncGenerator<AgentEvent> {

        const { sessionId, experimentId, workspace } = request;

        const chosen = pick(request.model);

        if (active.has(sessionId)) throw new Error('Duplicate session');

        const controller = new AbortController();

        const { signal } = controller;

        active.set(sessionId, controller);

        const base = () => ({ sessionId, experimentId, eventId: crypto.randomUUID(), timestamp: new Date().toISOString() });

        async function* watched(answer: ReturnType<typeof respond>): AsyncGenerator<AgentEvent, Reply> {

            try {

                for (;;) {

                    const step = await answer.next();

                    if (step.done) return step.value;
                    yield { ...base(), type: 'agent.progress', ...step.value };
                }
            } finally {

                // Whoever stops reading early also stops the request that is still open.
                await answer.return(undefined as never);
            }
        }

        try {

            const root = await realpath(workspace);

            const { definitions, lent, readOnly } = equip(request, hostTools);

            const turns: Turn[] = [{ results: [], parts: [openingMessage(request) + (await designNow(root, request))] }];

            let cutOff = 0;

            let empty = 0;

            // Whether anything came out of the run so far.
            let hasWorked = false;

            // An answer after a rest is a new paragraph of the reply, and so is every further message of one answer.
            let resumed = false;

            yield { ...base(), type: 'agent.started' };

            for (let turn = 0; ; turn++) {

                // The files on disk are judged after the run, so running out of turns is not a failure.
                if (turn >= maxTurns) {

                    yield { ...base(), type: 'agent.progress', kind: 'stage', message: STEP_LIMIT };

                    return;
                }

                const { items, texts, calls, end } = yield* watched(
                    respond({ model: chosen, system: systemPrompt(request, lent), turns, tools: definitions, effort, session: sessionId }, signal),
                );

                if (end === 'refused') throw new AgentError(name + ' declined this request.');

                if (end === 'cut') {

                    if (++cutOff > 2) throw new AgentError('The answers of ' + connection.within + ' were too long to finish. Ask for a smaller change.');
                    say(turns, CUT_OFF);
                    continue;
                }

                const visible = texts.filter((text) => text.trim());

                if (visible.length || calls.length) {

                    turns.push({ items });
                    hasWorked = true;
                    empty = 0;
                } else if (++empty <= 2) {

                    // Nothing, or only thoughts. Neither may stand alone in a conversation, so it is left out.
                    say(turns, EMPTY);
                    continue;
                } else if (!hasWorked) throw new AgentError(name + ' gave only empty answers. Try again or choose another model.', 'provider_failed');

                // Forward only visible text; never raw tool arguments or outputs.
                for (const text of visible) {

                    yield { ...base(), type: 'agent.message', message: (resumed ? '\n\n' : '') + text };
                    resumed = true;
                }

                if (!calls.length) {

                    const more = await standby?.(signal);

                    signal.throwIfAborted();

                    if (!more) return;
                    say(turns, more);
                    resumed = true;
                    empty = 0;
                    continue;
                }

                resumed = false;

                const results: HostTurn = { results: [], parts: [] };

                for (const call of calls) {

                    const { text, image, isError } = yield* useTool({ name: call.name, ...readArguments(call.arguments) }, { root, readOnly, lent, base, signal });

                    results.results.push({ id: call.id, text: (isError ? 'Error: ' : '') + (text || 'The image follows below.') });

                    if (image) results.parts.push({ png: Buffer.from(image).toString('base64'), from: call.name + ', call ' + call.id });
                }

                results.parts.push(...notesAfter(maxTurns - turn - 1, inbox));
                turns.push(results);
            }
        } finally {

            active.delete(sessionId);
        }
    }

    async function ask({ system, message, model: requested, effort = 'low', maxTokens = 2000, schema, image, signal = new AbortController().signal }: AskInput) {

        const parts = [...(image ? [{ png: Buffer.from(image).toString('base64'), from: 'the app' }] : []), message];

        const { texts, end } = await answerTo({ model: pick(requested), system, turns: [{ results: [], parts }], effort, schema, maxTokens: maxTokens + THINKING_TOKENS }, signal, {
            attempts: 2,
        });

        const text = texts.join('').trim();

        if (end !== 'complete' || !text) throw new AgentError(name + ' did not finish its answer.', 'provider_failed');

        // Without a strict format, models like to wrap JSON in a code block.
        return schema ? text.replace(/^```(?:json)?\s*|\s*```$/gi, '') : text;
    }

    /** Proves with one tiny request that the key and the model work. A server on somebody's own computer must also call the tool, because many models there cannot. */
    async function probe(signal: AbortSignal = new AbortController().signal) {

        // Small models sometimes answer in words first, so one miss proves nothing.
        for (let attempt = 1; attempt <= 2; attempt++) {

            const { calls } = await answerTo(
                {
                    model,
                    system: 'This tests a connection. Answer only with a tool call.',
                    turns: [{ results: [], parts: ['Call the tool confirm with ok set to true.'] }],
                    tools: [PROBE_TOOL],
                    effort: 'low',
                    maxTokens: 2000,
                },
                signal,
                { attempts: 1, patienceMs: Math.min(stallMs, 120_000) },
            ).catch((error: unknown) => {

                throw signal.aborted && isTimeout(signal.reason) ? connection.silent().problem : error;
            });

            if (wireName === 'responses' || calls.length) return;
        }

        throw new AgentError(noTools(model), 'tools_unsupported');
    }

    async function cancel(sessionId: string) {

        active.get(sessionId)?.abort();
    }

    return { hostTools: true, models, quickModel, run, ask, probe, cancel };
}

const isTimeout = (reason: unknown) => reason instanceof Error && reason.name === 'TimeoutError';

const LIST_MS = 20_000;

/** The IDs of the models the key can use. Free of charge; a refused key throws an AgentError. Empty for an own server that answers but has no list. */
async function listModels({ signal, ...options }: Pick<OpenAiOptions, 'name' | 'isOwnServer' | 'baseUrl' | 'apiKey' | 'fetch'> & { signal?: AbortSignal }): Promise<string[]> {

    const connection = connect(options);

    const limit = AbortSignal.any([AbortSignal.timeout(LIST_MS), ...(signal ? [signal] : [])]);

    const isOpenRouter = connection.host === 'openrouter.ai';

    try {

        // OpenRouter shows its models to everybody, so only this tells whether the key is good.
        if (isOpenRouter) await connection.send('/key', { signal: limit });

        const response = await connection.send('/models' + (isOpenRouter ? '?supported_parameters=tools' : ''), { signal: limit });

        const answer = parsed(await response.text());

        limit.throwIfAborted();

        if (isJson(answer) && answer.error) throw connection.explain({ status: 200, body: JSON.stringify(answer) });

        // Something else lives at this address, such as a web page.
        if (!Array.isArray(answer) && !(isJson(answer) && ('data' in answer || 'models' in answer))) throw connection.wrongAddress();

        const ids = listOf(isJson(answer) ? (answer.data ?? answer.models) : answer)
            .map(({ id, name }) => (textOf(id) || textOf(name)).replace(/^models\//, ''))
            // A batch model answers hours later.
            .filter((id) => ModelIdZod.safeParse(id).success && !(isOpenRouter && id.endsWith(':batch')));

        return ids.filter((id, index) => ids.indexOf(id) === index);
    } catch (error) {

        if (limit.aborted && isTimeout(limit.reason)) throw connection.silent().problem;

        // The name of a model can still be typed there, and the probe then shows whether the address is right.
        if (options.isOwnServer && error instanceof RequestError && error.isMissing) return [];

        throw error instanceof RequestError ? error.problem : limit.aborted ? error : connection.broken().problem;
    }
}

export const $$openai = { create, listModels } as const;
