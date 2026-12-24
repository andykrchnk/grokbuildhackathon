import { z } from 'zod';

import type { ToolAnswer, ToolDefinition } from './files.ts';

// A command line tool leads its conversation itself, so nobody can hand it a function. It can call
// the tools of an MCP server, though, and this is one for a single run: it listens on this computer
// only, answers nobody without the token of the run and is gone with it. The protocol is small
// enough to be written out here: https://modelcontextprotocol.io/specification/2025-11-25

/** The name of the server. The model meets the tools under it, such as `tendon__check_design`. */
export const SERVER = 'tendon';

/** The versions that speak HTTP like this, the newest first. */
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26'];

// A change of the design can carry whole files, which have half a megabyte at most.
const MAX_BODY = 4 * 1024 * 1024;

// Waiting for the team takes minutes. Without a sign of life the other side gives up on the call.
const BEAT_TIME = 5000;

const MessageZod = z.object({
    id: z.union([z.string(), z.number()]).optional(),
    method: z.string(),
    params: z.record(z.string(), z.unknown()).optional(),
});

const CallZod = z.object({ name: z.string(), arguments: z.unknown() });

/** The codes of JSON-RPC. */
const UNREADABLE = -32700;

const UNKNOWN_METHOD = -32601;

const WRONG_INPUT = -32602;

export type BridgeAnswer = ToolAnswer & {
    /** What the model reads after the result, such as a message from the user. */
    notes?: readonly string[];
};

export interface Bridge {
    url: string;
    token: string;
    /** Whether somebody has asked for the tools. */
    seen(): boolean;
    /** Ends every open call and resolves when none of them works any more. */
    close(): Promise<void>;
}

type BridgeOptions = {
    tools: readonly ToolDefinition[];
    /**
     * Runs one call. They never overlap, because each change of the design builds on the last. It may only
     * fail when the run is over: a tool that fails is an answer.
     */
    call(name: string, input: unknown, signal: AbortSignal): Promise<BridgeAnswer>;
    /** The time between two signs of life. */
    beatMs?: number;
};

type Id = string | number | null;

const reply = (id: Id, content: { result: object } | { error: { code: number; message: string } }, status = 200) => Response.json({ jsonrpc: '2.0', id, ...content }, { status });

const refuse = (id: Id, code: number, message: string, status?: number) => reply(id, { error: { code, message } }, status);

function contentOf({ text, image, notes = [] }: BridgeAnswer) {

    return [
        ...(text ? [{ type: 'text', text }] : []),
        ...(image ? [{ type: 'image', data: Buffer.from(image).toString('base64'), mimeType: 'image/png' }] : []),
        ...notes.map((note) => ({ type: 'text', text: note })),
    ];
}

export function openBridge({ tools, call, beatMs = BEAT_TIME }: BridgeOptions): Bridge {

    const token = crypto.randomUUID() + crypto.randomUUID();

    const closing = new AbortController();

    let seen = false;

    /** Calls without an answer so far. The client can give one up. */
    const waiting = new Map<unknown, AbortController>();

    /** The end of the last call, which the next one waits for. */
    let queue: Promise<unknown> = Promise.resolve();

    function inTurn<Result>(work: () => Promise<Result>) {

        const result = queue.then(work);

        queue = result.catch(() => {});

        return result;
    }

    /** Answers with a stream, which shows that the call is still alive and ends with its result. */
    function answerCall(id: Id, params: unknown, gone: AbortSignal) {

        const { data } = CallZod.safeParse(params);

        // Only what the run lends. Anything else could name a file tool, which the command line tool has itself.
        if (!data || !tools.some(({ name }) => name === data.name)) return refuse(id, WRONG_INPUT, 'Unknown tool');

        const givenUp = new AbortController();

        const signal = AbortSignal.any([closing.signal, gone, givenUp.signal]);

        waiting.set(id, givenUp);

        async function* stream() {

            let answer: BridgeAnswer | undefined;

            let failed = false;

            const work = inTurn(async () => {

                signal.throwIfAborted();
                answer = await call(data!.name, data!.arguments ?? {}, signal);
            })
                .catch(() => {

                    failed = true;
                })
                .finally(() => waiting.delete(id));

            yield ': started\n\n';

            while (!answer && !failed) {

                await Promise.race([work, Bun.sleep(beatMs)]);

                if (!answer && !failed) yield ': still working\n\n';
            }

            // The run or the connection is over, so nobody waits for an answer.
            if (!answer) return;

            yield 'event: message\ndata: ' + JSON.stringify({ jsonrpc: '2.0', id, result: { content: contentOf(answer), isError: Boolean(answer.isError) } }) + '\n\n';
        }

        // Bun sends what a generator yields at once. Only the types of the web do not know such a body.
        return new Response(stream() as unknown as ReadableStream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } });
    }

    async function answer(request: Request) {

        // Web pages cannot send this header without asking first, and nobody answers that question.
        if (request.headers.get('authorization') !== 'Bearer ' + token) return new Response(null, { status: 401 });

        // There is nothing to listen to between the calls.
        if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });

        const message = MessageZod.safeParse(await request.json().catch(() => undefined)).data;

        if (!message) return refuse(null, UNREADABLE, 'Not a message', 400);

        const { id, method, params } = message;

        if (id === undefined) {

            if (method === 'notifications/cancelled') waiting.get(params?.requestId)?.abort();

            return new Response(null, { status: 202 });
        }

        switch (method) {
            case 'initialize': {

                const wanted = String(params?.protocolVersion);

                return reply(id, {
                    result: {
                        protocolVersion: PROTOCOLS.includes(wanted) ? wanted : PROTOCOLS[0],
                        capabilities: { tools: {} },
                        serverInfo: { name: SERVER, version: '1' },
                    },
                });
            }

            case 'ping':
                return reply(id, { result: {} });
            case 'tools/list':
                seen = true;

                return reply(id, { result: { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) } });
            case 'tools/call':
                return answerCall(id, params, request.signal);
            default:
                return refuse(id, UNKNOWN_METHOD, 'Unknown method');
        }
    }

    const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        // A call may take as long as it needs.
        idleTimeout: 0,
        maxRequestBodySize: MAX_BODY,
        fetch: answer,
        // Never the page of the server that shows its code.
        error: () => new Response(null, { status: 500 }),
    });

    return {
        url: 'http://127.0.0.1:' + server.port + '/mcp',
        token,
        seen: () => seen,
        async close() {

            closing.abort();
            await queue;
            await server.stop(true);
        },
    };
}
