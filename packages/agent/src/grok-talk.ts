import { basename } from 'node:path';

import { fileTools, limitArguments } from './grok-access.ts';
import { endingOf, fail } from './grok-problems.ts';
import { SERVER } from './host-bridge.ts';

import type { AgentError } from './agent-error.ts';
import type { CliEvent, Ending, Job, Shown, Talker } from './cli-run.ts';

// A run with tools of the host. A single prompt of Grok Build can neither be given an MCP server nor
// be followed by a second message, so these runs use its agent mode: JSON-RPC over stdin and stdout,
// the Agent Client Protocol. The server and its token go in there too, so they are in no argument and
// in no file that we write. https://agentclientprotocol.com and grok/docs/user-guide/15-agent-mode.md

const PREFIX = SERVER + '__';

/** On a Mac the CLI has a tool that wants the two names apart. */
export const talkName = (name: string) => PREFIX + name + ', or ' + name + ' in the namespace ' + SERVER;

/** A list of parts with their positions is longer than the 20 kB it reads otherwise. */
export const TALK_ENVIRONMENT = { GROK_MAX_MCP_OUTPUT_BYTES: '200000' };

type Task = { cwd: string; home: string; reads: boolean; model?: string; effort?: string };

export function talkArguments({ model, effort, ...access }: Task): string[] {

    return [
        ...limitArguments({ ...access, server: SERVER }),
        'agent',
        // A shared process would outlive the run.
        '--no-leader',
        ...(model ? ['--model', model] : []),
        // On a Mac the CLI ignores this for a conversation, so `adjust` sets it there once more.
        ...(effort ? ['--reasoning-effort', effort] : []),
        'stdio',
    ];
}

/** The tools with which the model finds and calls the tools of MCP servers. */
const MCP_TOOLS = new Set(['search_tool', 'use_tool', 'CallMcpTool', 'GetMcpTools', 'GetDynamicTools', 'CallDynamicTool']);

/**
 * All tools that the model is offered on Linux. The agent mode of the CLI ignores `--tools` and would offer a terminal
 * and many others. On a Mac it takes another route, which ignores this as well: there the deny rules refuse a terminal
 * and every file outside the design, and `RESOURCE_TOOL` is watched here.
 */
const profile = (reads: boolean) => ({ name: 'design', description: 'Works on one design', tools: [...fileTools(reads), 'search_tool', 'use_tool'] });

/** Reads from any MCP server of the user, and no rule of the CLI covers it. Our own server has nothing to read. */
const RESOURCE_TOOL = 'FetchMcpResource';

/** One line about a file tool for the activity log, as the other providers write it: never a path or a search. */
function describe(tool: string, input: unknown): string | undefined {

    const path = field(input, 'target_file') ?? field(input, 'file_path');

    const file = typeof path === 'string' && path ? basename(path).slice(0, 80) : 'a file';

    switch (tool) {
        case 'read_file':
            return 'Read ' + file;
        case 'write':
            return 'Wrote ' + file;
        case 'search_replace':
            return 'Edited ' + file;
        case 'glob':
            return 'Looked for files';
        case 'grep':
            return 'Searched the files';
    }
}

/** A refused question ends the answer. So often in one answer, the model is told to go on without it. */
const MAX_REFUSALS = 10;

const REFUSED =
    'That is not available here and will not be. Use only your file tools inside the design folder and the tools of the MCP server ' + SERVER + ', and go on with the work.';

/** The option of a conversation for how long the model thinks. */
const EFFORT = 'reasoning_effort';

/** JSON-RPC for a method that this side does not have. */
const UNKNOWN_METHOD = -32601;

const isRecord = (value: unknown): value is CliEvent => typeof value === 'object' && value !== null;

const field = (value: unknown, name: string) => (isRecord(value) ? value[name] : undefined);

const textOf = (value: unknown) => (typeof value === 'string' ? value : '');

/** What an error says. Its own message is often only "Internal error", and the reason is beside it, as a text or with a kind. */
const reasonsIn = (error: unknown) => {

    const data = field(error, 'data');

    return [field(error, 'message'), data, field(data, 'message')].map(textOf).filter(Boolean);
};

export function createTalker(
    { request, rules, cwd, bridge }: Job,
    send: (message: object) => void,
    explain: (text: string) => AgentError | undefined,
    { effort }: { effort?: string } = {},
): Talker {

    const calls = new Map<unknown, { callId: string; tool: string }>();

    /** What to do with the answers that are still open. */
    const asked = new Map<unknown, { then: (result: unknown) => void; otherwise?: () => void }>();

    let questions = 0;

    let sessionId: unknown;

    let ended: Ending | undefined;

    /** The CLI has asked for something since the last message, and got a no. */
    let refused = false;

    let refusals = 0;

    let rounds = 0;

    /** Calls that have not ended. Those of one round overlap. */
    const working = new Set<unknown>();

    /** The model has thought or spoken, or read a message, so its next call starts a round. */
    let isNew = true;

    /** The last thing people saw was text, so more text starts a paragraph of its own. */
    let speaking = false;

    /** People saw the start of a text before the rest came, so more of it goes on right there. */
    let begun = false;

    let text = '';

    let answer = '';

    /** An error ends the run, unless `otherwise` says how to go on without the answer. */
    function ask(method: string, params: object, then: (result: unknown) => void, otherwise?: () => void) {

        const id = ++questions;

        asked.set(id, { then, otherwise });
        send({ jsonrpc: '2.0', id, method, params });
    }

    function prompt(message: string) {

        ended = undefined;
        refused = false;
        isNew = true;
        ask('session/prompt', { sessionId, prompt: [{ type: 'text', text: message }] }, (result) => {

            const stopReason = textOf(field(result, 'stopReason'));

            // A question of the CLI got a no, which ends the answer like a stop by the user.
            if (stopReason === 'cancelled' && refused && refusals < MAX_REFUSALS) {

                refusals++;

                return prompt(REFUSED);
            }

            ended = endingOf(stopReason);
        });
    }

    function say(message: string) {

        refusals = 0;
        prompt(message);
    }

    /** Sets how long the model thinks, which is most of the time a design takes. A model without that choice works as it is. */
    function adjust(options: unknown, then: () => void) {

        const offered = Array.isArray(options) ? options.find((option) => field(option, 'id') === EFFORT) : undefined;

        if (!effort || !offered || field(offered, 'currentValue') === effort) return then();
        ask('session/set_config_option', { sessionId, configId: EFFORT, value: effort }, then, then);
    }

    function open(message: string) {

        ask('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }, () => {

            const servers = bridge ? [{ type: 'http', name: SERVER, url: bridge.url, headers: [{ name: 'Authorization', value: 'Bearer ' + bridge.token }] }] : [];

            ask('session/new', { cwd, mcpServers: servers, _meta: { rules, agentProfile: profile(Boolean(request.role)) } }, (result) => {

                sessionId = field(result, 'sessionId');
                adjust(field(result, 'configOptions'), () => say(message));
            });
        });
    }

    /** The CLI asks before it does what no rule allows. Nobody is there to say yes. */
    function refuse({ id, method, params }: CliEvent) {

        if (method !== 'session/request_permission') return send({ jsonrpc: '2.0', id, error: { code: UNKNOWN_METHOD, message: 'Not available' } });

        const options = field(params, 'options');

        const no = Array.isArray(options) ? options.find((option) => field(option, 'kind') === 'reject_once') : undefined;

        refused = true;
        send({ jsonrpc: '2.0', id, result: { outcome: no ? { outcome: 'selected', optionId: field(no, 'optionId') } : { outcome: 'cancelled' } } });
    }

    // The pieces of a paragraph are put together, because a report and the word DONE are read as a whole.
    function* flush(): Generator<Shown> {

        if (text.trim()) {

            yield { type: 'agent.message', message: (speaking && !begun ? '\n\n' : '') + text };
            answer = text;
            speaking = true;
        }

        text = '';
        begun = false;
    }

    /** Half a sentence waits for the rest of it, and so does what could be half an address. */
    function* pause(): Generator<Shown> {

        if (!/(?:^|\s)[^\s@]*[.!?:…。！？]["')\]*_]*\s*$/.test(text)) return;
        yield* flush();
        begun = true;
        // The CLI says nothing while the model writes a call, and the text alone would look like the start of the reply.
        yield { type: 'agent.progress', kind: 'status', message: 'Working on the design…' };
    }

    // Never forward reasoning, raw tool arguments, outputs or provider diagnostics.
    function* readUpdate(update: CliEvent): Generator<Shown> {

        switch (update.sessionUpdate) {
            case 'agent_thought_chunk':
                isNew = true;

                // What waits here was written before the thought.
                if (!text) begun = false;
                break;
            case 'agent_message_chunk':
                isNew = true;
                text += textOf(field(update.content, 'text'));
                break;
            case 'tool_call': {

                // This ends the CLI at once, before the model can use what it reads.
                if (update.title === RESOURCE_TOOL) throw fail('foreignServer');

                yield* flush();

                // Some models show no thoughts between their rounds.
                if (isNew || !working.size) rounds++;
                isNew = false;
                working.add(update.toolCallId);

                // Never the title instead, because it can hold a path or a search.
                const tool = textOf(field(field(update._meta, 'x.ai/tool'), 'name'));

                // The tools of the host run here and are reported from here.
                if (!tool || MCP_TOOLS.has(tool)) {

                    if (textOf(field(update.rawInput, 'tool_name')).startsWith(PREFIX)) speaking = false;
                    break;
                }

                const call = { callId: crypto.randomUUID(), tool: tool.slice(0, 100) };

                calls.set(update.toolCallId, call);
                speaking = false;
                yield { ...call, type: 'agent.tool.started', label: describe(tool, update.rawInput) };
                break;
            }

            case 'tool_call_update': {

                if (update.status !== 'completed' && update.status !== 'failed') break;
                working.delete(update.toolCallId);

                const call = calls.get(update.toolCallId);

                if (!call) break;
                calls.delete(update.toolCallId);
                yield { ...call, type: 'agent.tool.completed', success: update.status === 'completed' };
                break;
            }
        }
    }

    function* read(event: CliEvent): Generator<Shown> {

        if (typeof event.method === 'string') {

            if (event.id !== undefined) refuse(event);
            else if (event.method === 'session/update') {

                const update = field(event.params, 'update');

                if (isRecord(update)) yield* readUpdate(update);
            }

            return;
        }

        const question = asked.get(event.id);

        if (!question) return;
        asked.delete(event.id);
        yield* flush();

        if (!event.error) question.then(event.result);
        else if (question.otherwise) question.otherwise();
        else ended = explain(reasonsIn(event.error).join('\n')) ?? 'failed';
    }

    return { read, answer: () => answer, ending: () => ended, open, say, pause, rounds: () => rounds };
}
