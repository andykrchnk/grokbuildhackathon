import { expect, test } from 'bun:test';

import { openBridge, type BridgeAnswer } from './host-bridge.ts';

type Call = (name: string, input: unknown, signal: AbortSignal) => Promise<BridgeAnswer>;

const TOOL = { name: 'check_design', description: 'Checks it.', inputSchema: { type: 'object' as const, properties: {} } };

/** A bridge with one tool, and a client for it. */
function connect(call: Call = async () => ({ text: 'It builds.' })) {

    const bridge = openBridge({ tools: [TOOL], call });

    const send = (body: unknown, { method = 'POST', token = bridge.token, signal }: { method?: string; token?: string; signal?: AbortSignal } = {}) =>
        fetch(bridge.url, {
            method,
            signal,
            headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
            ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
        });

    const ask = async (method: string, params?: object) =>
        (await send({ jsonrpc: '2.0', id: 7, method, params })).json() as Promise<{ id: number; result?: object; error?: object }>;

    /** The answer of a call, which comes as an event of a stream. */
    async function use(name = TOOL.name, input: unknown = {}) {

        const body = await (await send({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: input } })).text();

        const data = body.split('\n').find((line) => line.startsWith('data: '));

        return JSON.parse(data!.slice(6)) as { result: { content: object[]; isError: boolean } };
    }

    return Object.assign(bridge, { send, ask, use, [Symbol.asyncDispose]: () => bridge.close() });
}

test('a client learns the tools, and the host learns that it did', async () => {

    await using bridge = connect();

    expect(bridge.url).toMatch(/^http:\/\/127\.0\.0\.1:/);
    expect(await bridge.ask('initialize', { protocolVersion: '2025-06-18' })).toMatchObject({ id: 7, result: { protocolVersion: '2025-06-18', serverInfo: { name: 'tendon' } } });
    expect(await bridge.ask('initialize', { protocolVersion: '1999-01-01' })).toMatchObject({ result: { protocolVersion: '2025-11-25' } });
    expect((await bridge.send({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
    expect(await bridge.ask('ping')).toEqual({ jsonrpc: '2.0', id: 7, result: {} } as never);
    expect(bridge.seen()).toBe(false);
    expect(await bridge.ask('tools/list')).toMatchObject({ result: { tools: [TOOL] } });
    expect(bridge.seen()).toBe(true);
    expect(await bridge.ask('resources/list')).toMatchObject({ error: { code: -32601 } });
});

test('nobody gets in without the token, and nothing but messages is read', async () => {

    let called = false;

    await using bridge = connect(async () => {

        called = true;

        return { text: '' };
    });

    const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: TOOL.name, arguments: {} } };

    expect((await bridge.send(call, { token: 'wrong' })).status).toBe(401);
    expect((await fetch(bridge.url, { method: 'POST', body: JSON.stringify(call) })).status).toBe(401);
    expect((await bridge.send(undefined, { method: 'GET' })).status).toBe(405);
    expect((await bridge.send('{ broken')).status).toBe(400);
    expect((await bridge.send('"' + 'x'.repeat(5 * 1024 * 1024) + '"')).status).toBe(413);
    expect(called).toBe(false);
});

test('an answer carries the text, the picture and the notes', async () => {

    await using bridge = connect(async (_, input) => ({ text: JSON.stringify(input), image: new Uint8Array([1, 2]), notes: ['Make it blue.'], isError: true }));

    expect(await bridge.use(TOOL.name, { width: 4 })).toMatchObject({
        result: {
            isError: true,
            content: [
                { type: 'text', text: '{"width":4}' },
                { type: 'image', data: 'AQI=', mimeType: 'image/png' },
                { type: 'text', text: 'Make it blue.' },
            ],
        },
    });
});

test('a tool that the run does not lend is refused', async () => {

    await using bridge = connect();

    expect(await bridge.ask('tools/call', { name: 'write', arguments: {} })).toMatchObject({ error: { code: -32602 } });
    expect(await bridge.ask('tools/call', {})).toMatchObject({ error: { code: -32602 } });
});

test('calls wait for each other', async () => {

    const log: string[] = [];

    await using bridge = connect(async (_, input) => {

        log.push('start ' + String(input));
        await Bun.sleep(20);
        log.push('end ' + String(input));

        return { text: '' };
    });

    await Promise.all([bridge.use(TOOL.name, 'a'), bridge.use(TOOL.name, 'b')]);
    expect(log).toHaveLength(4);
    expect(log[1].replace('end', 'start')).toBe(log[0]);
    expect(log[3].replace('end', 'start')).toBe(log[2]);
});

test('a long call shows that it is alive before its answer', async () => {

    let finish = () => {};

    const bridge = openBridge({ tools: [TOOL], beatMs: 20, call: () => new Promise((resolve) => (finish = () => resolve({ text: 'It builds.' }))) });

    const response = await fetch(bridge.url, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + bridge.token },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: TOOL.name, arguments: {} } }),
    });

    let received = '';

    for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {

        received += chunk;

        if (received.split('still working').length === 3) finish();
    }

    expect(received).toContain('It builds.');
    await bridge.close();
});

test('the end of the bridge and a lost connection stop a call', async () => {

    const stopped: string[] = [];

    let started = () => {};

    const bridge = connect(async (_, input, signal) => {

        started();
        await new Promise((resolve) => signal.addEventListener('abort', resolve));
        await Bun.sleep(10);
        stopped.push(String(input));

        throw signal.reason;
    });

    const lost = new AbortController();

    const call = (input: string, signal?: AbortSignal) =>
        bridge
            .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: TOOL.name, arguments: input } }, { signal })
            .then((response) => response.text())
            .catch(() => 'gone');

    const begun = () => new Promise<void>((resolve) => (started = resolve));

    const running = begun();

    const first = call('lost', lost.signal);

    await running;

    const next = begun();

    const second = call('closed');

    lost.abort();
    await next;
    await bridge.close();
    // Closing waits until nothing works any more.
    expect(stopped).toEqual(['lost', 'closed']);
    expect(await first).toBe('gone');
    expect(await second).not.toContain('data:');
    expect(await fetch(bridge.url, { method: 'POST' }).catch(() => 'closed')).toBe('closed');
});

test('a call that the client gives up stops, and the next one gets its turn', async () => {

    let started = () => {};

    const begun = new Promise<void>((resolve) => (started = resolve));

    const bridge = connect(async (_, input, signal) => {

        if (input !== 'given up') return { text: 'Next.' };

        started();
        await new Promise((resolve) => signal.addEventListener('abort', resolve));

        throw signal.reason;
    });

    const call = (id: number, input: string) =>
        bridge.send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: TOOL.name, arguments: input } }).then((response) => response.text());

    const first = call(1, 'given up');

    await begun;

    const second = call(2, 'next');

    expect((await bridge.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } })).status).toBe(202);
    expect(await first).not.toContain('data:');
    expect(await second).toContain('Next.');
    await bridge.close();
});
