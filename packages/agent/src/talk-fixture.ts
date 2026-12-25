import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

// Stand-ins for the command line tools while they keep a conversation. They speak the protocols that
// Grok Build 2.0.21 and Claude Code 2.1.337 really spoke, down to a real client for the tools of the host.

export type Kind = 'grok' | 'claude';

type Content = { type: string; text?: string; data?: string; mimeType?: string };

type Result = { content: Content[]; isError: boolean };

/** What a test tells the stand-in to do. */
export interface StandIn {
    args: readonly string[];
    /** The next message to the model, once it is there. */
    prompt(): Promise<string>;
    say(text: string): void;
    /** Calls a tool of the host and returns the texts of the answer, or how the call failed. */
    call(name: string, input?: object): Promise<string>;
    /** The same, with everything that came back. */
    ask(name: string, input?: object): Promise<Result>;
    /** Uses a file tool of its own. */
    file(success?: boolean): void;
    /** Reads from an MCP server of the user. Only Grok Build on a Mac can. */
    resource(): void;
    /** Ends the answer. */
    end(reason?: string): void;
    /** Ends the answer of Grok Build with an error. */
    fail(error: object): void;
    /** Asks the person at the terminal, and returns the choice. Only Grok Build does. */
    permission(): Promise<string>;
    /** Keeps something for the test. */
    keep(name: string, value: unknown): void;
    sleep(ms: number): Promise<void>;
}

const write = (message: object) => process.stdout.write(JSON.stringify(message) + '\n');

type Server = { url: string; headers: Record<string, string> };

/** Asks the MCP server of the run, as a client of the protocol does. */
async function request({ url, headers }: Server, method: string, params: object, id = 1) {

    const response = await fetch(url, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });

    const body = await response.text();

    const data = body.startsWith('{')
        ? body
        : body
              .split('\n')
              .find((line) => line.startsWith('data: '))!
              .slice(6);

    return JSON.parse(data) as { result?: Result; error?: { message: string } };
}

async function connect(server: Server) {

    await request(server, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'stand-in', version: '1' } });
    await request(server, 'tools/list', {});
}

/** Plays a tool. `offline`: it never connects to the server. */
export async function play(kind: Kind, part: Part, offline = false) {

    const input = createInterface({ input: process.stdin })[Symbol.asyncIterator]();

    const args = process.argv.slice(2);

    let server: Server | undefined;

    let ids = 0;

    /** The request that the end of the answer belongs to. */
    let open: unknown;

    async function next() {

        const line = await input.next();

        // The host closed the conversation, and the tool leaves.
        if (line.done) process.exit(0);

        return JSON.parse(line.value) as { id?: unknown; method?: string; params?: Record<string, never>; result?: never; message?: { content: Content[] } };
    }

    const update = (content: object) => write({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: content } });

    const answer = (...content: object[]) => write({ type: 'assistant', message: { id: 'msg_' + ++ids, role: 'assistant', content }, parent_tool_use_id: null });

    const outcome = (id: string, content: unknown, is_error = false) =>
        write({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] } });

    if (kind === 'claude') {

        const config = JSON.parse(readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8')) as { mcpServers: { tendon: Server } };

        server = config.mcpServers.tendon;

        if (!offline) await connect(server);
    }

    async function ask(name: string, given: object = {}): Promise<Result> {

        const id = 'call-' + ++ids;

        if (kind === 'claude') answer({ type: 'tool_use', id, name: 'mcp__tendon__' + name, input: given });
        else {

            update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'secret-thought' } });
            update({
                sessionUpdate: 'tool_call',
                toolCallId: id,
                title: 'use_tool',
                rawInput: { tool_name: 'tendon__' + name, tool_input: given },
                _meta: { 'x.ai/tool': { name: 'use_tool' } },
            });
        }

        const { result, error } = await request(server!, 'tools/call', { name, arguments: given }, ids);

        const back = result ?? { content: [{ type: 'text', text: 'refused: ' + error!.message }], isError: true };

        if (kind === 'claude') outcome(id, back.content, back.isError);
        else update({ sessionUpdate: 'tool_call_update', toolCallId: id, status: back.isError ? 'failed' : 'completed' });

        return back;
    }

    const tool: StandIn = {
        args,
        ask,
        async prompt() {

            while (true) {

                const { id, method, params, message } = await next();

                if (message) return message.content[0].text!;

                if (method === 'initialize') write({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } });

                if (method === 'session/new') {

                    const { mcpServers, _meta } = params as unknown as {
                        mcpServers: { url: string; headers: { name: string; value: string }[] }[];
                        _meta: { rules: string; agentProfile: { tools: string[] } };
                    };

                    server = { url: mcpServers[0].url, headers: Object.fromEntries(mcpServers[0].headers.map((header) => [header.name, header.value])) };
                    tool.keep('rules', _meta.rules);
                    tool.keep('offered', _meta.agentProfile.tools);

                    if (!offline) await connect(server);
                    write({ jsonrpc: '2.0', id, result: { sessionId: 's1', configOptions: [{ id: 'reasoning_effort', currentValue: 'high' }] } });
                }

                if (method === 'session/set_config_option') {

                    tool.keep('option', params);

                    // Like a CLI that does not know the value.
                    if ((params as unknown as { value: string }).value === 'xhigh') write({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params' } });
                    else write({ jsonrpc: '2.0', id, result: { configOptions: [] } });
                }

                if (method === 'session/prompt') {

                    open = id;

                    return (params as unknown as { prompt: Content[] }).prompt[0].text!;
                }
            }
        },
        say(text) {

            if (kind === 'claude') return answer({ type: 'text', text });

            // It writes a piece for every word.
            for (const piece of text.split(/(?<= )/)) update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: piece } });
        },
        call: async (name, given) => (await ask(name, given)).content.map(({ type, text }) => text ?? type).join(' / '),
        file(success = true) {

            const id = 'call-' + ++ids;

            if (kind === 'claude') {

                answer({ type: 'tool_use', id, name: 'Read', input: { file_path: 'design.ts' } });

                return outcome(id, 'secret-content', !success);
            }

            update({ sessionUpdate: 'tool_call', toolCallId: id, title: 'Read', rawInput: { target_file: '/secret/design.ts' }, _meta: { 'x.ai/tool': { name: 'read_file' } } });
            update({ sessionUpdate: 'tool_call_update', toolCallId: id, status: success ? 'completed' : 'failed' });
        },
        resource: () => update({ sessionUpdate: 'tool_call', toolCallId: 'call-' + ++ids, title: 'FetchMcpResource' }),
        end(reason) {

            if (kind === 'grok') write({ jsonrpc: '2.0', id: open, result: { stopReason: reason ?? 'end_turn' } });
            else
                write({
                    type: 'result',
                    subtype: reason ?? 'success',
                    is_error: false,
                    stop_reason: 'end_turn',
                    result: 'Done.',
                    terminal_reason: 'completed',
                    permission_denials: [],
                });
        },
        fail: (error) => write({ jsonrpc: '2.0', id: open, error }),
        async permission() {

            const options = [
                { optionId: 'yes', kind: 'allow_once' },
                { optionId: 'no', kind: 'reject_once' },
            ];

            write({ jsonrpc: '2.0', id: 'question', method: 'session/request_permission', params: { sessionId: 's1', options } });

            const { result } = await next();

            return (result as unknown as { outcome: { optionId: string } }).outcome.optionId;
        },
        keep: (name, value) => writeFileSync(join(process.env.HOME!, name), typeof value === 'string' ? value : JSON.stringify(value)),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    };

    await part.act(tool);

    // Until the host closes the conversation.
    while (true) await next();
}

/** What a stand-in does, written as a method. It moves into a file of its own, so it sees nothing around it. */
export type Part = { act(tool: StandIn): Promise<void> };

/** Shell code that starts a stand-in. */
export function talk(kind: Kind, { act }: Part, offline = false) {

    const program = [
        'import { play } from ' + JSON.stringify(import.meta.path) + ';',
        'await play(' + JSON.stringify(kind) + ', { ' + act.toString() + ' }, ' + offline + ');',
    ].join('\n');

    return `cat > "$HOME/stand-in.ts" <<'END_OF_PROGRAM'\n${program}\nEND_OF_PROGRAM\nexec '${process.execPath}' "$HOME/stand-in.ts" "$@"\n`;
}
