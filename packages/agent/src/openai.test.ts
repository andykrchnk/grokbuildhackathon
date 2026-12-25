import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import type { AgentEvent, AgentRequest } from '@repo/types';

import { $$agent, $$openai, AgentError, type HostTool, type OpenAiOptions, type RunOptions } from './index.ts';

type Json = Record<string, any>;

type WireName = OpenAiOptions['wire'];

const KEY = 'sk-secret-key-1234567890';

const PNG = Uint8Array.from([137, 80, 78, 71, 1, 2, 3]);

const PNG_URL = 'data:image/png;base64,' + Buffer.from(PNG).toString('base64');

// ---- What the two APIs send -------------------------------------------------------------------

const encoder = new TextEncoder();

/** A stream of the given text, cut into pieces of `size` bytes, that ends, breaks or falls silent. */
function streamed(text: string, { size = 64, ending = 'close' }: { size?: number; ending?: 'close' | 'drop' | 'silent' } = {}) {

    const bytes = encoder.encode(text);

    let at = 0;

    return new Response(
        new ReadableStream({
            pull(controller) {

                if (at < bytes.length) {

                    controller.enqueue(bytes.slice(at, at + size));
                    at += size;

                    return;
                }

                if (ending === 'close') controller.close();
                else if (ending === 'drop') controller.error(new TypeError('terminated'));
                else return new Promise(() => {});
            },
        }),
        { headers: { 'content-type': 'text/event-stream; charset=utf-8' } },
    );
}

const encode = (events: (Json | string)[]) => events.map((event) => 'data: ' + (typeof event === 'string' ? event : JSON.stringify(event)) + '\n\n').join('');

const sse = (events: (Json | string)[], options?: Parameters<typeof streamed>[1]) => streamed(encode(events), options);

interface Use {
    id: string;
    name: string;
    args: string;
    /** Extra fields of the call that must come back. */
    extra?: Json;
}

interface Dialect {
    path: string;
    /** Items that the next request must send back for this answer. */
    text(value: string): { events: (Json | string)[]; items: Json[] };
    use(calls: Use[], thoughts?: string): { events: (Json | string)[]; items: Json[] };
    thoughts(): (Json | string)[];
    cut(): (Json | string)[];
    refused(): (Json | string)[];
    results(results: { id: string; text: string }[]): Json[];
    user(...parts: (string | { image: string })[]): Json;
    system(text: string): Json;
    conversation(body: Json): Json[];
    tools(body: Json): Json[];
}

const reasoning = (id: string) => ({ id, type: 'reasoning', summary: [{ type: 'summary_text', text: '**Sizing the wheels**\n\nThe bore…' }], encrypted_content: 'enc-' + id });

const message = (value: string) => ({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    status: 'completed',
    phase: 'final_answer',
    content: [{ type: 'output_text', text: value, annotations: [] }],
});

const responseEvents = (items: Json[], final: Json = {}) => [
    { type: 'response.created', response: { id: 'resp_1', status: 'in_progress', error: null, output: [] } },
    ...items.flatMap((item, output_index): Json[] => [
        { type: 'response.output_item.added', output_index, item: { ...item, ...(item.type === 'function_call' ? { arguments: '' } : {}) } },
        ...(item.type === 'reasoning'
            ? [
                  { type: 'response.reasoning_summary_part.added', item_id: item.id, output_index, summary_index: 0 },
                  ...['**Sizing', ' the wheels', '**\n\nThe bore…'].map((delta) => ({ type: 'response.reasoning_summary_text.delta', item_id: item.id, output_index, delta })),
              ]
            : []),
        ...(item.type === 'function_call'
            ? [item.arguments.slice(0, 5), item.arguments.slice(5)].map((delta) => ({ type: 'response.function_call_arguments.delta', output_index, item_id: item.id, delta }))
            : []),
        { type: 'response.output_item.done', output_index, item },
    ]),
    { type: 'response.completed', response: { id: 'resp_1', status: 'completed', error: null, output: items, ...final } },
];

const chunk = (delta: Json, finish_reason: string | null = null) => ({ id: 'chat_1', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] });

const DIALECTS: Record<WireName, Dialect> = {
    responses: {
        path: '/v1/responses',
        text: (value) => ({ events: responseEvents([message(value)]), items: [message(value)] }),
        use: (calls, thoughts) => {

            const items = [
                ...(thoughts ? [reasoning(thoughts)] : []),
                ...calls.map(({ id, name, args, extra }) => ({ id: 'fc_' + id, type: 'function_call', status: 'completed', call_id: id, name, arguments: args, ...extra })),
            ];

            return { events: responseEvents(items), items };
        },
        thoughts: () => responseEvents([reasoning('rs_alone')]),
        cut: () => [
            ...responseEvents([reasoning('rs_cut')]).slice(0, -1),
            { type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [reasoning('rs_cut')] } },
        ],
        refused: () => responseEvents([{ type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: 'No.' }] }]),
        results: (results) => results.map(({ id, text }) => ({ type: 'function_call_output', call_id: id, output: text })),
        user: (...parts) => ({
            type: 'message',
            role: 'user',
            content: parts.map((part) => (typeof part === 'string' ? { type: 'input_text', text: part } : { type: 'input_image', image_url: part.image, detail: 'auto' })),
        }),
        system: (text) => ({ type: 'message', role: 'system', content: [{ type: 'input_text', text }] }),
        conversation: (body) => body.input,
        tools: (body) => body.tools,
    },
    chat: {
        path: '/v1/chat/completions',
        text: (value) => ({
            events: [chunk({ role: 'assistant', content: '' }), ...[value.slice(0, 3), value.slice(3)].map((content) => chunk({ content })), chunk({}, 'stop'), '[DONE]'],
            items: [{ role: 'assistant', content: value }],
        }),
        use: (calls, thoughts) => ({
            events: [
                chunk({ role: 'assistant', content: null }),
                ...(thoughts ? [chunk({ reasoning_content: thoughts.slice(0, 2) }), chunk({ reasoning_content: thoughts.slice(2) })] : []),
                ...calls.flatMap(({ id, name, args, extra }, index) => [
                    chunk({ tool_calls: [{ index, id, type: 'function', function: { name, arguments: '' }, ...extra }] }),
                    ...[args.slice(0, 5), args.slice(5)].map((piece) => chunk({ tool_calls: [{ index, function: { arguments: piece } }] })),
                ]),
                chunk({}, 'tool_calls'),
                { id: 'chat_1', choices: [], usage: { total_tokens: 3 } },
                '[DONE]',
            ],
            items: [
                {
                    role: 'assistant',
                    ...(thoughts ? { reasoning_content: thoughts } : {}),
                    content: '',
                    tool_calls: calls.map(({ id, name, args, extra }) => ({ ...extra, id, type: 'function', function: { name, arguments: args } })),
                },
            ],
        }),
        thoughts: () => [chunk({ role: 'assistant', content: '', reasoning_content: 'Hm.' }), chunk({}, 'stop'), '[DONE]'],
        cut: () => [chunk({ role: 'assistant', content: 'Half a sen' }), chunk({}, 'length'), '[DONE]'],
        refused: () => [chunk({ role: 'assistant', content: '' }), chunk({}, 'content_filter'), '[DONE]'],
        results: (results) => results.map(({ id, text }) => ({ role: 'tool', tool_call_id: id, content: text })),
        user: (...parts) => ({
            role: 'user',
            content: parts.every((part) => typeof part === 'string')
                ? parts.join('\n\n')
                : parts.map((part) => (typeof part === 'string' ? { type: 'text', text: part } : { type: 'image_url', image_url: { url: part.image } })),
        }),
        system: (text) => ({ role: 'system', content: text }),
        conversation: (body) => body.messages,
        tools: (body) => body.tools.map((tool: Json) => tool.function),
    },
};

const WIRES: WireName[] = ['responses', 'chat'];

const refuse = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    typeof body === 'string' ? new Response(body, { status, headers }) : Response.json(body, { status, headers });

const invalid = (text: string, status = 400) => refuse(status, { error: { message: text, type: 'invalid_request_error', param: null, code: null } });

// ---- Running it -------------------------------------------------------------------------------

type Replies = (() => Response | Promise<Response>)[];

/** A transport that answers one request after the other and keeps what it was asked. */
function transport(replies: Replies) {

    const requests: { url: string; method: string; headers: Headers; body: Json }[] = [];

    const fetch = (async (url: string, init: RequestInit) => {

        const reply = replies[requests.length];

        requests.push({ url, method: init.method ?? 'GET', headers: new Headers(init.headers), body: init.body ? JSON.parse(String(init.body)) : {} });

        if (!reply) throw new Error('Unexpected request');

        return reply();
    }) as unknown as typeof globalThis.fetch;

    return { fetch, requests, bodies: () => requests.map(({ body }) => body) };
}

const options = (wire: WireName): OpenAiOptions => ({ name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', apiKey: KEY, wire, model: 'gpt-6.2-sol', retryMs: 1 });

const request: Omit<AgentRequest, 'workspace'> = {
    sessionId: 'session-1',
    experimentId: 'experiment-1',
    message: 'Make a car',
    instructions: 'Design rules',
    task: { requirements: 'Make a car' },
    previousIterations: [],
};

interface Setup extends Partial<OpenAiOptions> {
    tools?: HostTool[];
    host?: RunOptions;
    role?: AgentRequest['role'];
    pick?: string;
    files?: Record<string, string | Uint8Array>;
}

async function converse(wire: WireName, replies: Replies, { tools, host, role, pick, files = {}, ...rest }: Setup = {}) {

    const workspace = await mkdtemp(join(tmpdir(), 'openai-run-'));

    for (const [name, content] of Object.entries(files)) await writeFile(join(workspace, name), content);

    const { fetch, bodies, requests } = transport(replies);

    const agent = $$agent.create($$openai.create({ ...options(wire), fetch, ...rest }));

    const events: AgentEvent[] = [];

    let error: unknown;

    try {

        for await (const event of $$agent.run(agent, { ...request, workspace, role, model: pick }, tools, host)) events.push(event);
    } catch (cause) {

        error = cause;
    }

    const design = await readFile(join(workspace, 'design.ts'), 'utf8').catch(() => undefined);

    await rm(workspace, { recursive: true, force: true });

    return { bodies: bodies(), requests, events, error: error as AgentError | undefined, design };
}

const lines = (events: AgentEvent[]) => events.map((event) => ('message' in event ? event.type + ': ' + event.message : event.type));

const stages = (events: AgentEvent[]) => events.flatMap((event) => (event.type === 'agent.progress' && event.kind === 'stage' ? [event.message] : []));

const RETRY = 'Lost the connection to OpenAI. Trying again…';

const hostTool = (name: string, run: HostTool['run'] = async () => ({ text: 'ok' }), more: Partial<HostTool> = {}): HostTool => ({
    name,
    description: 'Does ' + name,
    inputSchema: { type: 'object', properties: { part: { type: 'string' } }, additionalProperties: false },
    run,
    ...more,
});

const OPENING =
    JSON.stringify({ task: { requirements: 'Make a car' } }) +
    '\n\ndesign.ts and assembly.json are still empty, so there is nothing to read or to search for. A new design starts with the call that writes them.';

for (const wire of WIRES) {

    const api = DIALECTS[wire];

    const say = (value: string) => () => sse(api.text(value).events);

    const use =
        (...calls: Use[]) =>
        () =>
            sse(api.use(calls).events);

    const call = (name: string, args: Json, id = 'call_' + name): Use => ({ id, name, args: JSON.stringify(args) });

    const read = call('Read', { path: 'design.ts' });

    describe('the ' + wire + ' wire', () => {

        test('a whole run writes the design, looks at a picture and finishes', async () => {

            const signature = wire === 'chat' ? { extra_content: { google: { thought_signature: 'c2lnbmVk' } } } : { provider_note: { keep: true } };

            const first = api.use([{ ...call('Write', { path: 'design.ts', content: 'export {}\n' }), extra: signature }, call('view_design', { part: 'wheel' })], 'rs_first');

            const second = api.use([call('Read', { path: 'preview.png' })]);

            const view = hostTool('view_design', async () => ({ text: '{"parts":1}', image: PNG, detail: '1 part' }), { label: () => 'Looking at the wheel' });

            const { bodies, requests, events, error, design } = await converse(wire, [() => sse(first.events), () => sse(second.events), say('The car is ready.')], {
                tools: [view],
                files: { 'preview.png': PNG },
                effort: 'medium',
            });

            expect(error).toBeUndefined();
            expect(design).toBe('export {}\n');

            const seen: unknown[] = events.map(({ sessionId, experimentId, eventId, timestamp, ...event }) => ('callId' in event ? { ...event, callId: undefined } : event));

            expect(seen).toEqual([
                { type: 'agent.started' },
                ...(wire === 'responses' ? [{ type: 'agent.progress', message: 'Sizing the wheels', kind: 'thought' }] : []),
                { type: 'agent.progress', message: 'Writing the design files…', kind: 'status' },
                { type: 'agent.tool.started', tool: 'Write', label: 'Wrote design.ts', callId: undefined },
                { type: 'agent.tool.completed', tool: 'Write', success: true, detail: '2 lines', callId: undefined },
                { type: 'agent.tool.started', tool: 'view_design', label: 'Looking at the wheel', callId: undefined },
                { type: 'agent.tool.completed', tool: 'view_design', success: true, detail: '1 part', callId: undefined },
                { type: 'agent.tool.started', tool: 'Read', label: 'Read preview.png', callId: undefined },
                { type: 'agent.tool.completed', tool: 'Read', success: true, callId: undefined },
                { type: 'agent.message', message: 'The car is ready.' },
            ]);

            const system =
                'Design rules Use the Write tool directly for edits. Use the requested sketch files if instructed. Final source files are design.ts and assembly.json. All paths are relative to the design workspace.';

            const opening = [api.system(system), api.user(OPENING)];

            expect(api.conversation(bodies[0]!)).toEqual(opening);

            const afterFirst = [
                ...opening,
                ...first.items,
                ...api.results([
                    { id: 'call_Write', text: 'Wrote design.ts' },
                    { id: 'call_view_design', text: '{"parts":1}' },
                ]),
                api.user('Image returned by view_design, call call_view_design:', { image: PNG_URL }),
            ];

            const { input, messages, tools, ...rest } = bodies[1]!;

            expect(input ?? messages).toEqual(afterFirst);

            expect(rest).toEqual(
                wire === 'responses'
                    ? {
                          model: 'gpt-6.2-sol',
                          store: false,
                          stream: true,
                          reasoning: { effort: 'medium', summary: 'auto' },
                          include: ['reasoning.encrypted_content'],
                          prompt_cache_key: 'session-1',
                      }
                    : { model: 'gpt-6.2-sol', stream: true, reasoning_effort: 'medium' },
            );

            expect(api.tools(bodies[1]!).map((tool) => tool.name)).toEqual(['Read', 'Write', 'Edit', 'view_design']);
            expect(tools[3]).toEqual(
                wire === 'responses'
                    ? { type: 'function', name: 'view_design', description: 'Does view_design', parameters: view.inputSchema, strict: false }
                    : { type: 'function', function: { name: 'view_design', description: 'Does view_design', parameters: view.inputSchema } },
            );

            expect(api.conversation(bodies[2]!)).toEqual([
                ...afterFirst,
                ...second.items,
                ...api.results([{ id: 'call_Read', text: 'The image follows below.' }]),
                api.user('Image returned by Read, call call_Read:', { image: PNG_URL }),
            ]);

            expect(requests[0]!.url).toBe('https://api.openai.com' + api.path);
            expect(requests[0]!.headers.get('authorization')).toBe('Bearer ' + KEY);
        });

        test('a stream may be cut anywhere, also inside a letter, and carry comments and other line breaks', async () => {

            const { events: sent, items } = api.use([call('Write', { path: 'design.ts', content: '// Kolečko “ß” 車輪 🛞\n' })]);

            const text = ': OPENROUTER PROCESSING\r\n\r\n' + 'event: note\r\nid: 1\r\n' + encode(sent).replaceAll('\n', '\r\n');

            for (const size of [1, 2, 3, 7, 1000]) {

                // The last event has no line break behind it.
                const { bodies, design, error } = await converse(wire, [() => streamed(text, { size }), () => streamed(encode(api.text('Fertig 🛞').events).trimEnd(), { size })]);

                expect(error).toBeUndefined();
                expect(design).toBe('// Kolečko “ß” 車輪 🛞\n');
                expect(api.conversation(bodies[1]!).slice(2, 2 + items.length)).toEqual(items);
            }
        });

        test('a server that ignores streaming answers in one piece', async () => {

            const whole =
                wire === 'responses'
                    ? { object: 'response', status: 'completed', error: null, output: api.use([read]).items }
                    : { object: 'chat.completion', choices: [{ index: 0, message: api.use([read]).items[0], finish_reason: 'tool_calls' }] };

            const { events, error } = await converse(wire, [() => Response.json(whole), say('Done.')], { files: { 'design.ts': 'export {}' } });

            expect(error).toBeUndefined();
            expect(lines(events)).toEqual(['agent.started', 'agent.tool.started', 'agent.tool.completed', 'agent.message: Done.']);
        });

        test('arguments that are not JSON run nothing, and the model hears about it', async () => {

            const ran: unknown[] = [];

            const build = hostTool('build', async (input) => {

                ran.push(input);

                return { text: 'ok' };
            });

            const { bodies, events, error } = await converse(
                wire,
                [
                    use(
                        { id: 'a', name: 'build', args: '{"part": "whe' },
                        { id: 'b', name: 'build', args: '' },
                        { id: 'n', name: 'build', args: 'null' },
                        { id: 'c', name: 'Write', args: '{"path":1}' },
                    ),
                    say('Done.'),
                ],
                { tools: [build] },
            );

            expect(error).toBeUndefined();
            // A call without arguments is an empty object.
            expect(ran).toEqual([{}, {}]);
            expect(events.filter((event) => event.type === 'agent.tool.completed').map((event) => event.success)).toEqual([false, true, true, false]);

            const told = api.conversation(bodies[1]!);

            expect(told.slice(-4)).toEqual(
                api.results([
                    { id: 'a', text: 'Error: The arguments are not valid JSON. Send the whole call again.' },
                    { id: 'b', text: 'ok' },
                    { id: 'n', text: 'ok' },
                    { id: 'c', text: 'Error: INVALID_JSON: input does not match the tool schema' },
                ]),
            );
            // Broken arguments of the past would make some servers refuse the conversation.
            expect(JSON.stringify(told)).not.toContain('whe');
        });

        test('a tool that does not exist and one that fails are answered, not fatal', async () => {

            const broken = hostTool('build', async () => {

                throw new Error('Internal detail');
            });

            const { bodies, events, error } = await converse(wire, [use(call('bash', { command: 'ls' }), call('build', {})), say('Done.')], { tools: [broken] });

            expect(error).toBeUndefined();
            expect(api.conversation(bodies[1]!).slice(-2)).toEqual(
                api.results([
                    { id: 'call_bash', text: 'Error: Unknown tool bash' },
                    { id: 'call_build', text: 'Error: Tool failed' },
                ]),
            );
            expect(JSON.stringify(events)).not.toContain('Internal detail');
        });

        test('an answer cut off by the output limit is discarded and continued in smaller steps', async () => {

            const { bodies, events, error } = await converse(wire, [() => sse(api.cut()), say('Done.')]);

            expect(error).toBeUndefined();
            expect(lines(events).at(-1)).toBe('agent.message: Done.');

            const opening = api.conversation(bodies[1]!);

            expect(opening).toHaveLength(2);
            expect(JSON.stringify(opening[1])).toContain('smaller steps');

            const endless = await converse(wire, [() => sse(api.cut()), () => sse(api.cut()), () => sse(api.cut())]);

            expect(endless.error?.message).toContain('too long to finish');
        });

        test('an empty answer or one of thoughts alone is asked again and left out of the conversation', async () => {

            const { bodies, events, error } = await converse(wire, [use(read), () => sse(api.thoughts()), say('Done.')], { files: { 'design.ts': '' } });

            expect(error).toBeUndefined();
            expect(lines(events).at(-1)).toBe('agent.message: Done.');
            expect(api.conversation(bodies[2]!)).toEqual([
                ...api.conversation(bodies[1]!),
                api.user('Your previous answer was empty. Go on with the next tool call, or finish with a short reply.'),
            ]);

            // After real work a model that has nothing to say ends the run; one that never says anything fails it.
            const quiet = () => sse(api.thoughts());

            expect((await converse(wire, [use(read), quiet, quiet, quiet])).error).toBeUndefined();
            expect((await converse(wire, [quiet, quiet, quiet])).error).toMatchObject({ code: 'provider_failed', message: expect.stringContaining('empty answers') });
        });

        test('a declined request says so', async () => {

            const { error, bodies } = await converse(wire, [() => sse(api.refused())]);

            expect(bodies).toHaveLength(1);
            expect(error).toBeInstanceOf(AgentError);
            expect(error?.message).toBe('OpenAI declined this request.');
        });

        for (const [name, failure] of [
            ['a dropped connection', () => sse(api.text('Do').events.slice(0, 2), { ending: 'drop' })],
            ['a stream that ends too early', () => sse(api.text('Do').events.slice(0, 2))],
            ['a silent stream', () => sse(api.text('Do').events.slice(0, 1), { ending: 'silent' })],
            ['an overload inside the stream', () => sse([...api.text('Do').events.slice(0, 1), { error: { code: 502, message: 'Provider disconnected' } }])],
            ['an overload', () => refuse(503, { error: { message: 'Overloaded', type: 'server_error' } })],
            ['a page of a proxy', () => refuse(502, '<html><body>Bad gateway</body></html>', { 'content-type': 'text/html' })],
            [
                'a failed request',
                () => {

                    throw Object.assign(new TypeError('fetch failed'), { code: 'ECONNRESET' });
                },
            ],
        ] as const) {

            test(name + ' is asked again with the same conversation', async () => {

                // After a tenth of this time without news a run says that it still thinks, so only the silent stream gets a short one.
                const stallMs = name === 'a silent stream' ? 1000 : 20_000;

                const { bodies, events, error } = await converse(wire, [failure, say('Done.')], { stallMs });

                expect(error).toBeUndefined();
                expect(lines(events)).toEqual(['agent.started', 'agent.progress: ' + RETRY, 'agent.message: Done.']);
                expect(bodies[1]).toEqual(bodies[0]!);
            });
        }

        test('an answer that is complete counts although the connection stays open', async () => {

            const { events, bodies } = await converse(wire, [() => sse(api.text('Done.').events, { ending: 'silent' })], { stallMs: 5000 });

            expect(bodies).toHaveLength(1);
            expect(lines(events)).toEqual(['agent.started', 'agent.message: Done.']);
        });

        test('it gives up after five tries, with the reason', async () => {

            const down = () => refuse(503, 'upstream connect error');

            const { bodies, events, error } = await converse(wire, [down, down, down, down, down, down]);

            expect(bodies).toHaveLength(5);
            expect(stages(events)).toEqual([RETRY, RETRY, RETRY, RETRY]);
            expect(error).toMatchObject({ code: 'provider_failed', message: 'OpenAI is overloaded or has a problem right now. Try again in a few minutes.' });
        });

        test('a rate limit waits as long as the provider asks, and a very long one ends the run', async () => {

            const limit =
                (headers: Record<string, string>, text = 'Rate limit reached') =>
                () =>
                    refuse(429, { error: { message: text, type: 'tokens', code: 'rate_limit_exceeded' } }, headers);

            const started = Date.now();

            const { events, error } = await converse(wire, [limit({ 'retry-after-ms': '40' }), limit({}, 'Rate limit reached. Please try again in 60ms.'), say('Done.')]);

            expect(error).toBeUndefined();
            expect(Date.now() - started).toBeGreaterThanOrEqual(95);
            expect(stages(events)).toEqual(Array(2).fill('OpenAI asks for a short break. Trying again soon…'));

            const long = await converse(wire, [limit({ 'retry-after': '3600' })]);

            expect(long.bodies).toHaveLength(1);
            expect(long.error).toMatchObject({ code: 'rate_limited' });
        });

        test('waits grow with every try', async () => {

            const down = () => refuse(500, '');

            const started = Date.now();

            await converse(wire, [down, down, down, say('Done.')], { retryMs: 20 });

            expect(Date.now() - started).toBeGreaterThanOrEqual(135);
        });

        test('a permanent error inside a stream ends the run at once', async () => {

            const { bodies, error } = await converse(wire, [
                () => sse([...api.text('Do').events.slice(0, 1), { type: 'error', error: { type: 'insufficient_quota', code: 'credit_balance_exhausted', message: 'No credit' } }]),
            ]);

            expect(bodies).toHaveLength(1);
            expect(error).toMatchObject({ code: 'no_credit' });
        });

        test('a conversation that is too long says what to do', async () => {

            const { bodies, error } = await converse(wire, [
                () => refuse(400, { error: { message: 'Your input exceeds the context window of this model.', code: 'context_length_exceeded' } }),
            ]);

            expect(bodies).toHaveLength(1);
            expect(error).toMatchObject({ code: 'context_too_long', message: expect.stringContaining('gpt-6.2-sol') });
        });

        test('a model without eyes goes on without the images and hears about it once', async () => {

            const view = hostTool('view_design', async () => ({ text: '{"parts":1}', image: PNG }));

            const again = call('view_design', { part: 'axle' }, 'second');

            const { bodies, events, error } = await converse(
                wire,
                [use(call('view_design', {}, 'first')), () => invalid('This model does not support image inputs'), use(again), say('Done.')],
                { tools: [view] },
            );

            expect(error).toBeUndefined();
            expect(stages(events)).toEqual([]);
            expect(JSON.stringify(bodies[1])).toContain(PNG_URL);

            const note = 'This model cannot see images, so every image was left out. Go on with files, measurements and other text results instead.';

            expect(api.conversation(bodies[2]!).slice(-2)).toEqual([...api.results([{ id: 'first', text: '{"parts":1}' }]), api.user(note)]);
            // The next picture is not even tried.
            expect(api.conversation(bodies[3]!).at(-1)).toEqual(api.results([{ id: 'second', text: '{"parts":1}' }])[0]!);
            expect(JSON.stringify(bodies[3]).split(note)).toHaveLength(2);
            expect(JSON.stringify(bodies[3])).not.toContain('base64');
        });

        test('what a model does not know is left out once and for all', async () => {

            const reasoningOf = (body: Json) => (wire === 'responses' ? body.reasoning?.effort : body.reasoning_effort);

            const { bodies, events, error } = await converse(
                wire,
                [() => invalid("Unsupported parameter: 'reasoning.effort' is not supported with this model."), use(read), say('Done.')],
                { effort: 'high' },
            );

            expect(error).toBeUndefined();
            expect(stages(events)).toEqual([]);
            expect(bodies.map(reasoningOf)).toEqual(['high', undefined, undefined]);

            const unverified = await converse(wire, [
                () => invalid('Your organization must be verified to stream this model.'),
                () =>
                    Response.json(
                        wire === 'responses'
                            ? { status: 'completed', output: [message('Done.')] }
                            : { choices: [{ message: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' }] },
                    ),
            ]);

            expect(unverified.error).toBeUndefined();
            expect(unverified.bodies.map((body) => body.stream)).toEqual([true, undefined]);
            expect(lines(unverified.events).at(-1)).toBe('agent.message: Done.');
        });

        test('a server that knows only simple schemas gets simple ones', async () => {

            const world = hostTool('set_world', undefined, {
                inputSchema: {
                    type: 'object',
                    properties: {
                        driver: { type: ['string', 'null'], description: 'Motor' },
                        features: {
                            type: 'array',
                            maxItems: 3,
                            items: { oneOf: [{ type: 'object', properties: { type: { type: 'string', const: 'ramp' } }, required: ['type'], additionalProperties: false }] },
                        },
                    },
                    additionalProperties: false,
                },
            });

            const { bodies, error } = await converse(
                wire,
                [
                    () =>
                        refuse(400, [
                            {
                                error: {
                                    code: 400,
                                    message: 'Invalid JSON payload received. Unknown name "const" at \'tools.function_declarations[3]\'',
                                    status: 'INVALID_ARGUMENT',
                                },
                            },
                        ]),
                    say('Done.'),
                ],
                { tools: [world] },
            );

            expect(error).toBeUndefined();
            expect(api.tools(bodies[1]!)[3]!.parameters).toEqual({
                type: 'object',
                properties: {
                    driver: { type: 'string', description: 'Motor' },
                    features: { type: 'array', items: { anyOf: [{ type: 'object', properties: { type: { type: 'string', enum: ['ramp'] } }, required: ['type'] }] } },
                },
            });
        });

        test('roles that may only read get no tools of the host, and a specialist gets no file tools', async () => {

            for (const role of ['planner', 'reviewer', 'observer', 'repair', 'sketch'] as const) {

                const { bodies } = await converse(wire, [use(call('Write', { path: 'design.ts', content: 'x' })), say('Done.')], { role, tools: [hostTool('build')] });

                expect(api.tools(bodies[0]!).map((tool) => tool.name)).toEqual(['Read']);
                expect(JSON.stringify(bodies[1])).toContain('This session may only read files');
                expect(api.conversation(bodies[0]!)[0]).toEqual(api.system(role === 'observer' ? 'Design rules Read preview.png first.' : 'Design rules'));
            }

            const { bodies } = await converse(wire, [say('Done.')], { role: 'specialist', tools: [hostTool('build')] });

            expect(api.tools(bodies[0]!).map((tool) => tool.name)).toEqual(['Read', 'build']);
        });

        test('notes arrive after the results, and the last round reads none', async () => {

            const notes = ['Wheel modeler: the bore is 8 mm', 'Never read'];

            const { bodies, events, error } = await converse(wire, [use(read), use(read)], { maxTurns: 2, host: { inbox: () => notes.shift() } });

            expect(error).toBeUndefined();
            expect(api.conversation(bodies[1]!).at(-1)).toEqual(api.user('Wheel modeler: the bore is 8 mm'));
            expect(notes).toEqual(['Never read']);
            expect(lines(events).at(-1)).toBe('agent.progress: Reached the step limit of one run');

            const many = await converse(wire, Array(8).fill(use(read)), { maxTurns: 8 });

            expect(JSON.stringify(api.conversation(many.bodies[2]!).at(-1))).toContain('You have 6 rounds of tool calls left');
        });

        test('an agent that is done can be given more and keeps the whole conversation', async () => {

            const more = ['Review to you: widen the bore', undefined];

            const { bodies, events, error } = await converse(wire, [say('The wheel is built.'), say('The bore is wider.')], { host: { standby: async () => more.shift() } });

            expect(error).toBeUndefined();
            expect(lines(events)).toEqual(['agent.started', 'agent.message: The wheel is built.', 'agent.message: \n\nThe bore is wider.']);
            expect(api.conversation(bodies[1]!).slice(2)).toEqual([...api.text('The wheel is built.').items, api.user('Review to you: widen the bore')]);
        });

        test('cancelling ends a run that waits for an answer, for a retry or for more work', async () => {

            const workspace = await mkdtemp(join(tmpdir(), 'openai-cancel-'));

            const waits: [Replies, Partial<OpenAiOptions>, RunOptions?][] = [
                [[() => sse(api.text('Do').events.slice(0, 1), { ending: 'silent' })], {}],
                [[() => refuse(503, '')], { retryMs: 60_000 }],
                [
                    [say('Done.')],
                    {},
                    {
                        standby: (signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
                    },
                ],
            ];

            for (const [replies, more, host] of waits) {

                const { fetch } = transport(replies);

                const agent = $$agent.create($$openai.create({ ...options(wire), fetch, ...more }));

                const started = Date.now();

                const run = (async () => {

                    for await (const _ of $$agent.run(agent, { ...request, workspace }, [], host));
                })();

                setTimeout(() => void $$agent.cancel(agent, request.sessionId), 30);

                expect(((await run.catch((error: unknown) => error)) as Error).name).toBe('AbortError');
                expect(Date.now() - started).toBeLessThan(2000);
            }

            await rm(workspace, { recursive: true, force: true });
        });

        test('one session runs once at a time, and leaving it early frees it', async () => {

            const { fetch } = transport([() => sse(api.text('Do').events.slice(0, 1), { ending: 'silent' }), say('Done.')]);

            const workspace = await mkdtemp(join(tmpdir(), 'openai-twice-'));

            const agent = $$agent.create($$openai.create({ ...options(wire), fetch }));

            const first = $$agent.run(agent, { ...request, workspace });

            await first.next();
            await expect($$agent.run(agent, { ...request, workspace }).next()).rejects.toThrow('Duplicate session');
            await first.return(undefined);
            expect((await $$agent.run(agent, { ...request, workspace }).next()).value).toMatchObject({ type: 'agent.started' });
            await rm(workspace, { recursive: true, force: true });
        });

        test('long thoughts keep saying that the model still works', async () => {

            const slow = new Response(
                new ReadableStream({
                    async start(controller) {

                        for (const event of [
                            ...Array(8).fill(wire === 'chat' ? chunk({ reasoning_content: 'Hm' }) : { type: 'response.in_progress' }),
                            ...api.text('Done.').events,
                        ]) {

                            await Bun.sleep(15);
                            controller.enqueue(encoder.encode(encode([event])));
                        }

                        controller.close();
                    },
                }),
            );

            const { events, error } = await converse(wire, [() => slow], { stallMs: 100 });

            expect(error).toBeUndefined();
            expect(lines(events).filter((line) => line === 'agent.progress: Thinking…').length).toBeGreaterThan(3);
        });

        test('ask gives one answer without tools', async () => {

            const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false };

            const { fetch, bodies } = transport([say('{"ok":true}'), () => invalid('response_format json_schema is not supported'), say('```json\n{"ok":true}\n```'), say('Yes.')]);

            const agent = $$agent.create($$openai.create({ ...options(wire), quickModel: 'gpt-6-luna', fetch }));

            const question = { system: 'Answer', message: 'Is it?', maxTokens: 1000 };

            expect(await $$agent.ask(agent, { ...question, model: 'gpt-6-luna', schema, image: PNG })).toBe('{"ok":true}');

            expect(bodies()[0]).toEqual(
                wire === 'responses'
                    ? {
                          model: 'gpt-6-luna',
                          input: [api.system('Answer'), api.user('Image returned by the app:', { image: PNG_URL }, 'Is it?')],
                          store: false,
                          stream: true,
                          reasoning: { effort: 'low' },
                          text: { format: { type: 'json_schema', name: 'answer', schema, strict: true } },
                          max_output_tokens: 9000,
                      }
                    : {
                          model: 'gpt-6-luna',
                          messages: [api.system('Answer'), api.user('Image returned by the app:', { image: PNG_URL }, 'Is it?')],
                          stream: true,
                          reasoning_effort: 'low',
                          response_format: { type: 'json_schema', json_schema: { name: 'answer', schema, strict: true } },
                          max_tokens: 9000,
                      },
            );

            // Without a strict format the schema goes into the instructions, and the code block around the answer goes away.
            expect(await $$agent.ask(agent, { ...question, schema })).toBe('{"ok":true}');
            expect(JSON.stringify(api.conversation(bodies()[2]!)[0])).toContain('JSON Schema');
            expect(bodies()[2]!.text ?? bodies()[2]!.response_format).toBeUndefined();
            expect(bodies()[2]!.model).toBe('gpt-6.2-sol');
            expect(await $$agent.ask(agent, question)).toBe('Yes.');
        });

        test('ask fails with a reason and stops with its caller', async () => {

            const ask = (replies: Replies, signal?: AbortSignal) =>
                $$openai.create({ ...options(wire), fetch: transport(replies).fetch }).ask!({ system: 'Answer', message: 'Is it?', signal }).catch((error: unknown) => error);

            const down = () => refuse(500, '');

            expect(await ask([down, down])).toMatchObject({ code: 'provider_failed' });
            expect(await ask([() => sse(api.cut())])).toMatchObject({ message: 'OpenAI did not finish its answer.' });
            expect(await ask([() => sse(api.thoughts())])).toMatchObject({ message: 'OpenAI did not finish its answer.' });
            expect(await ask([() => sse([], { ending: 'silent' })], AbortSignal.timeout(20))).toMatchObject({ name: 'TimeoutError' });
        });

        test('the probe is one tiny request with one tool', async () => {

            const { fetch, bodies } = transport([use(call('confirm', { ok: true }))]);

            await $$openai.create({ ...options(wire), fetch }).probe!();

            const [body] = bodies();

            expect(api.tools(body!).map((tool) => tool.name)).toEqual(['confirm']);
            expect(body!.max_output_tokens ?? body!.max_tokens).toBe(2000);
            expect(JSON.stringify(body).length).toBeLessThan(1000);
        });

        test('the probe fails with a code, at once', async () => {

            const probe = (replies: Replies, more: Partial<OpenAiOptions> = {}, signal?: AbortSignal) =>
                $$openai.create({ ...options(wire), fetch: transport(replies).fetch, ...more }).probe!(signal).catch((error: unknown) => error);

            const silent = () => sse([], { ending: 'silent' });

            expect(await probe([() => refuse(503, '')])).toMatchObject({ code: 'provider_failed' });
            expect(await probe([() => refuse(429, {})])).toMatchObject({ code: 'rate_limited' });
            expect(await probe([silent], { stallMs: 20 })).toMatchObject({ code: 'timed_out' });
            expect(await probe([silent], {}, AbortSignal.timeout(20))).toMatchObject({ code: 'timed_out' });
            expect(await probe([() => invalid('registry.ollama.ai/library/gemma:2b does not support tools')])).toMatchObject({ code: 'tools_unsupported' });
        });
    });
}

describe('a server on somebody’s own computer', () => {

    const { text, use } = DIALECTS.chat;

    const say = (value: string) => () => sse(text(value).events);

    test('must call the tool of the probe, but may miss it once', async () => {

        const provider = (replies: Replies) => $$openai.create({ ...options('chat'), name: 'Ollama', model: 'gemma:2b', fetch: transport(replies).fetch });

        await provider([say('Sure, I can do that.'), () => sse(use([{ id: 'a', name: 'confirm', args: '{"ok":true}' }]).events)]).probe!();

        expect(await provider([say('Sure.'), say('Confirmed.')]).probe!().catch((error: unknown) => error)).toMatchObject({
            code: 'tools_unsupported',
            message: expect.stringContaining('Choose a model with tool support'),
        });
    });

    test('a provider with its own tool format does not have to prove it', async () => {

        await $$openai.create({ ...options('responses'), fetch: transport([() => sse(DIALECTS.responses.text('Ok.').events)]).fetch }).probe!();
    });

    test('gets no authorization without a key, and its thinking stays out of the reply', async () => {

        const { requests, events, bodies } = await converse('chat', [say('<think>The user wants…</think>\n\nThe car is ready.')], { apiKey: undefined });

        expect(requests[0]!.headers.has('authorization')).toBe(false);
        expect('reasoning_effort' in bodies[0]!).toBe(false);
        expect(lines(events).at(-1)).toBe('agent.message: The car is ready.');
    });

    const header = (name: string, more: Json = {}) => ({ function: { name, arguments: '' }, ...more });

    const piece = (args: unknown, more: Json = {}) => ({ function: { arguments: args }, ...more });

    // How servers really number, name and cut the calls of one answer.
    const shapes: Record<string, Json[][]> = {
        'in pieces with an index': [
            [header('build', { index: 0, id: 'a' })],
            [piece('{"part":', { index: 0 })],
            [piece('"wheel"}', { index: 0 })],
            [header('build', { index: 1, id: 'b' })],
            [piece('{"part":"axle"}', { index: 1 })],
        ],
        'whole, in one delta': [
            [
                { index: 0, id: 'a', function: { name: 'build', arguments: '{"part":"wheel"}' } },
                { index: 1, id: 'b', function: { name: 'build', arguments: '{"part":"axle"}' } },
            ],
        ],
        'whole, with the same index': [
            [{ index: 0, id: 'a', function: { name: 'build', arguments: '{"part":"wheel"}' } }],
            [{ index: 0, id: 'b', function: { name: 'build', arguments: '{"part":"axle"}' } }],
        ],
        'without an index': [[header('build', { id: 'a' })], [piece('{"part":', { id: 'a' })], [piece('"wheel"}')], [header('build', { id: 'b' })], [piece('{"part":"axle"}')]],
        'without an ID': [[header('build', { index: 0 })], [piece('{"part":"wheel"}', { index: 0 })], [header('build', { index: 1 })], [piece('{"part":"axle"}', { index: 1 })]],
        'without index and ID': [[{ function: { name: 'build', arguments: '{"part":"wheel"}' } }], [{ function: { name: 'build', arguments: '{"part":"axle"}' } }]],
        'with the name in every piece': [
            [{ index: 0, id: 'a', function: { name: 'build', arguments: '{"part":' } }],
            [{ index: 0, id: 'a', function: { name: 'build', arguments: '"wheel"}' } }],
            [{ index: 1, id: 'b', function: { name: 'build', arguments: '{"part":"axle"}' } }],
        ],
        'with a new ID in every piece': [
            [header('build', { index: 0, id: 'a' })],
            [piece('{"part":"wheel"}', { index: 0, id: 'x' })],
            [header('build', { index: 1, id: 'b' })],
            [piece('{"part":"axle"}', { index: 1, id: 'y' })],
        ],
        'as an object': [
            [{ index: 0, id: 'a', function: { name: 'build', arguments: { part: 'wheel' } } }],
            [{ index: 1, id: 'b', function: { name: 'build', arguments: { part: 'axle' } } }],
        ],
        interleaved: [
            [header('build', { index: 0, id: 'a' }), header('build', { index: 1, id: 'b' })],
            [piece('{"part":"axle"}', { index: 1 })],
            [piece('{"part":"wheel"}', { index: 0 })],
        ],
    };

    for (const [name, deltas] of Object.entries(shapes)) {

        test('two calls ' + name, async () => {

            const ran: unknown[] = [];

            const build = hostTool('build', async (input) => {

                ran.push(input);

                return { text: 'Built ' + (input as Json).part };
            });

            const { bodies, error } = await converse('chat', [() => sse([...deltas.map((tool_calls) => chunk({ tool_calls })), chunk({}, 'stop'), '[DONE]']), say('Done.')], {
                tools: [build],
            });

            expect(error).toBeUndefined();
            expect(ran).toEqual([{ part: 'wheel' }, { part: 'axle' }]);

            const [answer, ...results] = bodies[1]!.messages.slice(2);

            const ids = answer.tool_calls.map((item: Json) => item.id);

            expect(new Set(ids).size).toBe(2);
            expect(answer.tool_calls.map((item: Json) => JSON.parse(item.function.arguments))).toEqual(ran);
            expect(results).toEqual([
                { role: 'tool', tool_call_id: ids[0], content: 'Built wheel' },
                { role: 'tool', tool_call_id: ids[1], content: 'Built axle' },
            ]);
        });
    }

    test('over a real connection it streams, stops when cancelled and says when it is not running', async () => {

        const closed = Promise.withResolvers<void>();

        const server = Bun.serve({
            port: 0,
            hostname: '127.0.0.1',
            async fetch(incoming) {

                const { messages } = (await incoming.json()) as Json;

                if (messages.length > 2) {

                    incoming.signal.addEventListener('abort', () => closed.resolve());

                    return sse([chunk({ content: 'Thinking about it' })], { ending: 'silent' });
                }

                return sse(use([{ id: 'a', name: 'Write', args: JSON.stringify({ path: 'design.ts', content: 'export {}' }) }]).events, { size: 40 });
            },
        });

        const place = '127.0.0.1:' + server.port;

        const baseUrl = 'http://' + place + '/v1/';

        const provider = $$openai.create({ name: 'Ollama', baseUrl, wire: 'chat', model: 'qwen3:8b', retryMs: 1 });

        const workspace = await mkdtemp(join(tmpdir(), 'openai-local-'));

        const events: AgentEvent[] = [];

        const run = (async () => {

            for await (const event of provider.run({ ...request, workspace })) {

                events.push(event);

                if (event.type === 'agent.tool.completed') setTimeout(() => void provider.cancel(request.sessionId), 60);
            }
        })();

        expect(((await run.catch((error: unknown) => error)) as Error).name).toBe('AbortError');
        expect(await readFile(join(workspace, 'design.ts'), 'utf8')).toBe('export {}');
        expect(lines(events)).toEqual(['agent.started', 'agent.progress: Writing the design files…', 'agent.tool.started', 'agent.tool.completed']);
        await closed.promise;
        await server.stop(true);

        for (const attempt of [() => provider.probe!(), () => $$openai.listModels({ name: 'Ollama', baseUrl })])
            expect(await attempt().catch((error: unknown) => error)).toMatchObject({
                code: 'unreachable',
                message: 'Ollama does not answer at ' + place + '. Check that it is running and that the address is right.',
            });

        await rm(workspace, { recursive: true, force: true });
    });
});

test('a key never follows a redirect to another address', async () => {

    const reached: string[] = [];

    const other = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch(incoming) {

            reached.push(incoming.url);

            return Response.json({ data: [] });
        },
    });

    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => Response.redirect('http://127.0.0.1:' + other.port + '/v1/models', 307) });

    const place = { name: 'Ollama', baseUrl: 'http://127.0.0.1:' + server.port + '/v1', apiKey: KEY };

    for (const attempt of [() => $$openai.listModels(place), () => $$openai.create({ ...place, wire: 'chat', model: 'qwen3:8b' }).probe!()])
        expect(await attempt().catch((error: unknown) => error)).toMatchObject({ code: 'unreachable' });

    expect(reached).toEqual([]);
    await Promise.all([server.stop(true), other.stop(true)]);
});

test('the Responses wire keeps extras apart: summaries and encrypted thoughts go first, the effort stays', async () => {

    const { bodies, error } = await converse(
        'responses',
        [
            () => invalid('Your organization must be verified to generate reasoning summaries.'),
            () => invalid('Encrypted content is not supported with this model.'),
            () => sse(DIALECTS.responses.text('Done.').events),
        ],
        { effort: 'low' },
    );

    expect(error).toBeUndefined();
    expect(bodies.map(({ reasoning: thoughts, include }) => ({ thoughts, include }))).toEqual([
        { thoughts: { effort: 'low', summary: 'auto' }, include: ['reasoning.encrypted_content'] },
        { thoughts: { effort: 'low' }, include: ['reasoning.encrypted_content'] },
        { thoughts: { effort: 'low' }, include: undefined },
    ]);
});

test('the Responses wire takes the items of the stream when the last event has none, and every message is a paragraph', async () => {

    const items = [reasoning('rs_1'), { ...message('First.'), phase: 'commentary' }, { ...message('Second.'), id: 'msg_2' }];

    const more = ['Go on', undefined];

    const { bodies, events } = await converse('responses', [() => sse(responseEvents(items, { output: [] })), () => sse(DIALECTS.responses.text('Third.').events)], {
        host: { standby: async () => more.shift() },
    });

    expect(bodies[1]!.input.slice(2, 5)).toEqual(items);
    expect(lines(events).filter((line) => line.startsWith('agent.message'))).toEqual(['agent.message: First.', 'agent.message: \n\nSecond.', 'agent.message: \n\nThird.']);
});

test('the Responses wire hears a failed response', async () => {

    const failed = { type: 'response.failed', response: { status: 'failed', error: { code: 'server_error', message: 'The server had an error' }, output: [] } };

    const { events, error } = await converse('responses', [() => sse([failed]), () => sse(DIALECTS.responses.text('Done.').events)]);

    expect(error).toBeUndefined();
    expect(stages(events)).toEqual([RETRY]);

    const limited = { type: 'error', code: 'rate_limit_exceeded', message: 'Slow down', param: null };

    expect(stages((await converse('responses', [() => sse([limited]), () => sse(DIALECTS.responses.text('Done.').events)])).events)[0]).toContain('short break');
});

describe('errors', () => {

    const SECRET = 'raw provider text ' + KEY;

    const openai = (text: string, code: string | null = null, type = 'invalid_request_error') => ({ error: { message: text + ' ' + SECRET, type, code, param: null } });

    const html = { 'content-type': 'text/html; charset=UTF-8' };

    const cases: [string, AgentError['code'], number, unknown, Record<string, string>?][] = [
        [
            'xAI refuses a key',
            'key_refused',
            400,
            { code: 'invalid-argument', error: 'Incorrect API key provided. You can obtain an API key from https://console.x.ai. ' + SECRET },
        ],
        [
            'xAI has no credit',
            'no_credit',
            403,
            { code: 'The caller does not have permission', error: "Your newly created team doesn't have any credits yet. You can purchase credits on https://console.x.ai." },
        ],
        [
            'xAI is out of credit',
            'no_credit',
            429,
            { code: 'Some resource has been exhausted', error: 'Your team has either used all available credits or reached its monthly spending limit.' },
        ],
        [
            'xAI does not know a model',
            'model_unavailable',
            404,
            {
                code: 'Some requested entity was not found',
                error: "The model grok-4.7-max does not exist or your team does not have access to it. Please ensure you're using the correct API key.",
            },
        ],
        [
            'xAI finds it too long',
            'context_too_long',
            400,
            { code: 'invalid-argument', error: "This model's maximum prompt length is 500000 but the request contains 537812 tokens." },
        ],
        ['OpenAI refuses a key', 'key_refused', 401, openai('Incorrect API key provided: sk-…', 'invalid_api_key')],
        ['OpenAI refuses a scope', 'key_refused', 403, openai('You have insufficient permissions for this operation. Missing scopes: model.request.')],
        [
            'OpenAI has no credit',
            'no_credit',
            429,
            openai('You exceeded your current quota, please check your plan and billing details.', 'credit_balance_exhausted', 'insufficient_quota'),
        ],
        ['OpenAI has no credit, told by the type', 'no_credit', 429, openai('You exceeded your current quota.', null, 'insufficient_quota')],
        ['OpenAI reaches a spend limit', 'no_credit', 429, openai('Limit reached.', 'project_spend_limit_exceeded')],
        ['OpenAI reaches a usage limit', 'no_credit', 429, openai('Limit reached.', 'organization_usage_limit_exceeded')],
        [
            'OpenAI limits a request that is too large',
            'rate_limited',
            429,
            openai('Request too large for gpt-6.2-sol on tokens per min (TPM): Limit 30000, Requested 90000.', 'rate_limit_exceeded'),
        ],
        ['OpenAI does not know a model', 'model_unavailable', 404, openai('The model `gpt-9` does not exist or you do not have access to it.', 'model_not_found')],
        ['OpenAI finds it too long', 'context_too_long', 400, openai('Your input exceeds the context window of this model.', 'context_length_exceeded')],
        ['OpenAI is not offered here', 'provider_failed', 403, openai('Country, region, or territory not supported', 'unsupported_country_region_territory')],
        ['Gemini refuses a key', 'key_refused', 400, { error: { code: 400, message: 'Please pass a valid API key', status: 'INVALID_ARGUMENT' } }],
        ['Gemini refuses a key, in a list', 'key_refused', 400, [{ error: { code: 400, message: 'Please pass a valid API key', status: 'INVALID_ARGUMENT' } }]],
        [
            'Gemini blocks a leaked key',
            'key_refused',
            403,
            [{ error: { code: 403, message: 'Your API key was reported as leaked. Please use another API key.', status: 'PERMISSION_DENIED' } }],
        ],
        ['Gemini has no credit', 'no_credit', 402, [{ error: { code: 402, message: 'Payment needed', status: 'FAILED' } }]],
        [
            'Gemini has no free use of a model',
            'no_credit',
            429,
            [{ error: { code: 429, message: 'You exceeded your current quota. Quota exceeded for metric, limit: 0, model: gemini-4-carbon', status: 'RESOURCE_EXHAUSTED' } }],
        ],
        [
            'Gemini does not know a model',
            'model_unavailable',
            404,
            [{ error: { code: 404, message: 'models/gemini-9 is not found for API version v1main, or is not supported for generateContent.', status: 'NOT_FOUND' } }],
        ],
        [
            'Gemini is not offered here',
            'provider_failed',
            400,
            [{ error: { code: 400, message: 'User location is not supported for the API use.', status: 'FAILED_PRECONDITION' } }],
        ],
        ['OpenRouter refuses a key', 'key_refused', 401, { error: { message: 'User not found.', code: 401 } }],
        ['OpenRouter has no credit', 'no_credit', 402, { error: { message: 'This request requires more credits, or fewer max_tokens.', code: 402 } }],
        ['OpenRouter does not know a model', 'model_unavailable', 400, { error: { message: 'x-ai/grok-99 is not a valid model ID', code: 400 } }],
        ['OpenRouter has no tools for a model', 'tools_unsupported', 404, { error: { message: 'No endpoints found that support tool use.', code: 404 } }],
        [
            'OpenRouter passes on an error',
            'context_too_long',
            400,
            {
                error: {
                    message: 'Provider returned error',
                    code: 400,
                    metadata: { raw: '{"error":{"message":"prompt is too long: 230000 tokens"}}', provider_name: 'Anthropic' },
                },
            },
        ],
        ['Ollama does not have a model', 'model_unavailable', 404, { error: { message: 'model "qwen3:8b" not found, try pulling it first', type: 'api_error' } }],
        ['Ollama has no tools for a model', 'tools_unsupported', 400, { error: { message: 'registry.ollama.ai/library/gemma:2b does not support tools', type: 'api_error' } }],
        [
            'vLLM has no tool parser',
            'tools_unsupported',
            400,
            { object: 'error', message: '"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set', code: 400 },
        ],
        [
            'llama.cpp finds it too long',
            'context_too_long',
            400,
            { error: { code: 400, message: 'the request exceeds the available context size. try increasing the context size', type: 'exceed_context_size_error' } },
        ],
        ['an address without the API', 'unreachable', 404, '404 page not found'],
        ['an address with another API', 'unreachable', 404, { detail: 'Not Found' }],
        ['LM Studio at another path', 'unreachable', 200, { error: 'Unexpected endpoint or method. (POST /responses)' }],
        ['a web page', 'unreachable', 200, '<!doctype html><title>Hello</title>', html],
        ['a firewall', 'unreachable', 403, '<html>Blocked. Your API key…</html>', html],
        ['a redirect', 'unreachable', 302, '', { location: 'https://login.example.com' }],
        ['a request that is too large', 'context_too_long', 413, ''],
        ['a bad request without a reason', 'provider_failed', 400, ''],
        ['a bad request with an unknown reason', 'provider_failed', 422, { detail: [{ loc: ['body'], msg: SECRET }] }],
    ];

    for (const wire of WIRES) {

        for (const [name, code, status, body, headers] of cases) {

            test(name + ' (' + wire + ')', async () => {

                const { bodies, error } = await converse(wire, [() => refuse(status, body, headers)]);

                expect(error).toBeInstanceOf(AgentError);
                expect({ code: error?.code, tries: bodies.length }).toEqual({ code, tries: 1 });
                expect(error!.message).toMatch(/^[A-Z][^{}<>]+\.$/);
                expect(error!.message).toMatch(/OpenAI|gpt-6\.2-sol/);

                // Neither the key nor the provider's own words may travel with the error.
                expect(Bun.inspect(error)).not.toContain(KEY);
                expect(Bun.inspect(error)).not.toContain('raw provider text');
            });
        }
    }

    test('passing failures of every shape keep their code when nothing helps', async () => {

        const passing: [AgentError['code'], () => Response][] = [
            [
                'rate_limited',
                () => refuse(429, openai('Rate limit reached for gpt-6.2-sol: Limit 30000, Used 29000. You can add a payment method at …/billing.', 'rate_limit_exceeded')),
            ],
            [
                'rate_limited',
                () =>
                    refuse(429, [{ error: { code: 429, message: 'You exceeded your current quota, please check your plan and billing details.', status: 'RESOURCE_EXHAUSTED' } }]),
            ],
            ['rate_limited', () => refuse(429, '')],
            ['timed_out', () => refuse(504, '<html>Gateway timeout</html>', html)],
            ['provider_failed', () => refuse(529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })],
            ['provider_failed', () => refuse(500, '<html>Oops</html>', html)],
        ];

        for (const [code, reply] of passing) {

            const { bodies, error } = await converse('chat', Array(5).fill(reply));

            expect({ code: error?.code, tries: bodies.length }).toEqual({ code, tries: 5 });
        }
    });

    test('a missing key is not a wrong one', async () => {

        for (const status of [401, 403]) {

            const { error } = await converse('chat', [() => refuse(status, { error: 'Not allowed' })], { apiKey: undefined });

            expect(error).toMatchObject({ code: 'key_missing', message: 'OpenAI needs an API key. Add one and try again.' });
        }
    });

    test('an untrusted certificate is not a missing connection', async () => {

        const { error, bodies } = await converse('chat', [
            () => {

                throw Object.assign(new Error('unable to verify ' + KEY), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' });
            },
        ]);

        expect(bodies).toHaveLength(1);
        expect(error).toMatchObject({ code: 'unreachable', message: expect.stringContaining('secure connection') });
        expect(Bun.inspect(error)).not.toContain(KEY);
    });
});

describe('the list of models', () => {

    const list = async (replies: Replies, more: Partial<Parameters<typeof $$openai.listModels>[0]> = {}) => {

        const { fetch, requests } = transport(replies);

        const result = await $$openai.listModels({ name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', apiKey: KEY, fetch, ...more }).catch((error: AgentError) => error);

        return { result, requests };
    };

    test('holds clean IDs from every shape', async () => {

        const { result, requests } = await list([
            () =>
                Response.json({
                    object: 'list',
                    data: [{ id: 'models/gemini-4-neon' }, { id: 'gemini-4-neon' }, { id: 'qwen3:8b' }, { id: '' }, { id: 7 }, null, { id: 'bad id' }],
                }),
        ]);

        expect(result).toEqual(['gemini-4-neon', 'qwen3:8b']);
        expect(requests).toMatchObject([{ url: 'https://api.openai.com/v1/models', method: 'GET' }]);
        expect(requests[0]!.headers.get('authorization')).toBe('Bearer ' + KEY);

        expect((await list([() => Response.json([{ id: 'a' }])])).result).toEqual(['a']);
        expect((await list([() => Response.json({ models: [{ name: 'models/b' }] })])).result).toEqual(['b']);
        // Ollama without any model.
        expect((await list([() => Response.json({ object: 'list', data: null })])).result).toEqual([]);
    });

    test('asks OpenRouter for the key first, because anybody can see its models', async () => {

        const more = { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' };

        const good = await list(
            [() => Response.json({ data: { label: 'sk-or-…' } }), () => Response.json({ data: [{ id: 'x-ai/grok-4.7' }, { id: 'x-ai/grok-4.7:batch' }] })],
            more,
        );

        expect(good.result).toEqual(['x-ai/grok-4.7']);
        expect(good.requests.map(({ url }) => url)).toEqual(['https://openrouter.ai/api/v1/key', 'https://openrouter.ai/api/v1/models?supported_parameters=tools']);

        const bad = await list([() => refuse(401, { error: { message: 'No auth credentials found', code: 401 } })], more);

        expect(bad.result).toMatchObject({ code: 'key_refused', message: expect.stringContaining('OpenRouter') });
        expect(bad.requests).toHaveLength(1);
    });

    test('fails with a reason', async () => {

        expect((await list([() => refuse(400, { code: 'invalid-argument', error: 'Incorrect API key provided.' })])).result).toMatchObject({ code: 'key_refused' });
        expect((await list([() => new Response('<html>', { headers: { 'content-type': 'text/html' } })])).result).toMatchObject({ code: 'unreachable' });
        expect((await list([() => new Response('Ollama is running')], { baseUrl: 'http://localhost:11434' })).result).toMatchObject({
            code: 'unreachable',
            message: 'No OpenAI-compatible API answers at localhost:11434. Check the address; most end with /v1.',
        });
        expect((await list([() => Response.json({ hello: 'world' })])).result).toMatchObject({ code: 'unreachable' });

        const slow = (async (_url: string, { signal }: RequestInit) =>
            new Promise((_resolve, reject) => {

                if (signal!.aborted) reject(signal!.reason);
                signal!.addEventListener('abort', () => reject(signal!.reason));
            })) as unknown as typeof globalThis.fetch;

        expect((await list([], { fetch: slow, signal: AbortSignal.timeout(10) })).result).toMatchObject({ code: 'timed_out' });
        expect((await list([], { fetch: slow, signal: AbortSignal.abort() })).result).toMatchObject({ name: 'AbortError' });
    });
});

describe('the server of the user', () => {

    const own = { name: 'Your model server', isOwnServer: true, baseUrl: 'http://localhost:8080/v1' };

    const down = async () => {

        throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' });
    };

    test.each([
        [
            'has no credit',
            () => refuse(402, ''),
            'no_credit',
            'Your account at your model server has no credit left or reached its spending limit. Add credit or raise the limit there, then try again.',
        ],
        [
            'gets too much',
            () => refuse(429, ''),
            'rate_limited',
            'Your model server limits how much you may use, and that limit is reached. Wait a few minutes and try again, or choose another model.',
        ],
        [
            'does not have the model',
            () => refuse(404, 'model "x" not found'),
            'model_unavailable',
            'Your model server does not offer the model qwen3:8b. Load it there, or choose another model.',
        ],
        ['breaks off', () => sse([], { ending: 'drop' }), 'unreachable', 'The connection to your model server broke off. Check that it is still running and try again.'],
        ['does not run', down, 'unreachable', 'Your model server does not answer at localhost:8080. Check that it is running and that the address is right.'],
        ['has no API here', () => refuse(404, 'page not found'), 'unreachable', 'No OpenAI-compatible API answers at localhost:8080. Check the address.'],
    ] as const)('is told apart from a company when it %s', async (_name, reply, code, message) => {

        for (const baseUrl of [own.baseUrl, 'https://llm.example.com/v1']) {

            const { fetch } = transport([reply]);

            const error = await $$openai.create({ ...own, baseUrl, wire: 'chat', model: 'qwen3:8b', fetch }).probe!().catch((cause: unknown) => cause);

            expect(error).toMatchObject({ code, message: message.replace('localhost:8080', new URL(baseUrl).host) });
        }
    });

    test('needs time to load a model', async () => {

        const { fetch } = transport([() => sse([], { ending: 'silent' })]);

        const error = await $$openai.create({ ...own, wire: 'chat', model: 'qwen3:8b', fetch, stallMs: 20 }).probe!().catch((cause: unknown) => cause);

        expect(error).toMatchObject({ code: 'timed_out', message: 'Your model server did not answer in time. Try again once the model has loaded, or choose a smaller one.' });
    });

    test('reads well inside a sentence', async () => {

        const { events, error } = await converse('chat', [() => refuse(503, ''), ...[1, 2, 3].map(() => () => sse(DIALECTS.chat.cut()))], own);

        expect(lines(events)).toContain('agent.progress: Lost the connection to your model server. Trying again…');
        expect(error?.message).toBe('The answers of your model server were too long to finish. Ask for a smaller change.');
    });

    test('may have no list of models, which says nothing about the address yet', async () => {

        const list = (reply: () => Response | Promise<Response>, more: Partial<OpenAiOptions> = {}) =>
            $$openai.listModels({ ...own, ...more, fetch: transport([reply]).fetch }).catch((error: unknown) => error);

        const page = (status: number) => () => new Response('<html>Cannot GET /v1/models</html>', { status, headers: { 'content-type': 'text/html' } });

        for (const reply of [() => refuse(404, ''), () => refuse(405, ''), page(404), () => refuse(404, { error: 'Unexpected endpoint or method. (GET /v1/models)' })])
            expect(await list(reply)).toEqual([]);

        // Something else lives there, nothing answers, or a key is missing.
        for (const reply of [page(200), () => Response.json({ hello: 'world' }), down]) expect(await list(reply)).toMatchObject({ code: 'unreachable' });
        expect(await list(() => refuse(401, ''))).toMatchObject({ code: 'key_missing' });
        // A company always has a list.
        expect(await list(() => refuse(404, ''), { name: 'OpenAI', isOwnServer: false, baseUrl: 'https://api.openai.com/v1' })).toMatchObject({ code: 'unreachable' });
        // The hint about /v1 is only for an address without it.
        expect(await list(page(200), { baseUrl: 'http://localhost:8080' })).toMatchObject({ message: expect.stringContaining('most end with /v1') });
        expect(await list(page(200))).toMatchObject({ message: 'No OpenAI-compatible API answers at localhost:8080. Check the address.' });
    });
});

test('the chosen model leads the list, and only listed models can be picked', async () => {

    const models = [
        { id: 'grok-4.7', label: 'Grok 4.7', detail: 'New designs', recommended: true },
        { id: 'grok-4.6', label: 'Grok 4.6', detail: 'Older' },
    ];

    const listed = $$openai.create({ ...options('responses'), model: 'grok-4.6', models, quickModel: 'grok-mini' });

    expect(listed.models?.map(({ id }) => id)).toEqual(['grok-4.6', 'grok-4.7']);
    expect(listed.quickModel).toBe('grok-mini');
    expect(listed.hostTools).toBe(true);

    const missing = $$openai.create({ ...options('chat'), model: 'qwen3:8b' });

    expect(missing.models).toEqual([{ id: 'qwen3:8b', label: 'qwen3:8b', detail: 'Configured default' }]);

    const say = () => sse(DIALECTS.responses.text('Done.').events);

    const run = async (pick?: string) => (await converse('responses', [say], { model: 'grok-4.7', models, quickModel: 'grok-mini', pick })).bodies[0]!.model;

    expect([await run(), await run('grok-4.6'), await run('grok-mini'), await run('claude-opus-5-6')]).toEqual(['grok-4.7', 'grok-4.6', 'grok-mini', 'grok-4.7']);
});
