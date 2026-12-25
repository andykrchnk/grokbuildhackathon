import { writeFile } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';

import type { AgentModel } from '@repo/types';

import { problems, type FailureName } from './claude-code-problems.ts';
import { defineTool, type CliDefinition } from './cli.ts';
import { openingMessage, writingStatus } from './files.ts';
import { SERVER } from './host-bridge.ts';

import type { CliEvent, Ending, Job, Shown, Talker } from './cli-run.ts';

// Claude Code works with the account of whoever uses it: on their own computer as they installed it, and on
// a server that offers it after they signed in there, in a home of their own. It finds the sign-in itself:
// nothing here copies or passes on a credential.

const { fail, explain } = problems;

/** The tool finds the newest model of each name itself. */
const MODELS: readonly AgentModel[] = [
    { id: 'opus', label: 'Opus', detail: 'New designs and most changes', recommended: true },
    { id: 'fable', label: 'Fable', detail: 'The hardest problems', highUsage: true },
    { id: 'sonnet', label: 'Sonnet', detail: 'Quick edits and small fixes' },
];

/** One turn is one answer with all its tool calls. */
const MAX_TURNS = 30;

/** How the tool names the tools of an MCP server. */
const PREFIX = 'mcp__' + SERVER + '__';

// Longer than any tool of the host takes. By default a call must answer within a minute and may not
// be silent for five, and after two it would go on in the background without the model.
const CALL_TIME = 30 * 60_000;

/** What a run with tools of the host adds to the arguments, and the file that says where they are. */
async function connect({ url, token }: NonNullable<Job['bridge']>, scratch: string) {

    // Not in the arguments, because everybody on the computer can read those.
    const config = join(scratch, 'mcp.json');

    const server = { type: 'http', url, headers: { Authorization: 'Bearer ' + token }, timeout: CALL_TIME, alwaysLoad: true };

    await writeFile(config, JSON.stringify({ mcpServers: { [SERVER]: server } }), { mode: 0o600 });

    return ['--input-format', 'stream-json', '--mcp-config', config, '--allowedTools', PREFIX + '*'];
}

/** The plans of a person. The settings that an organization sends reach the members of Team and Enterprise, and a sign-in that names no plan could be anything. */
const PERSONAL = ['pro', 'max'];

/** On a server for everybody it cannot start the program that searches files, so there it only reads them. */
const toolsFor = (role: unknown, hosted: boolean | undefined) => ['Read', ...(role ? [] : ['Write', 'Edit']), ...(hosted ? [] : ['Glob', 'Grep'])].join(',');

/** Its own default thinks longer. The roles beside the design answer one short question, and most of their answers are checked by a program. */
const effortFor = (role: unknown) => (role && role !== 'specialist' ? 'low' : 'medium');

async function launch({ request, rules, scratch, model, effort = effortFor(request.role), bridge, hosted }: Parameters<CliDefinition['launch']>[0]) {

    // Everybody on the computer can read the arguments of a program, and these rules can hold the whole design.
    const file = join(scratch, 'rules.txt');

    await writeFile(file, rules, { mode: 0o600 });

    return {
        args: [
            '-p',
            '--output-format',
            'stream-json',
            '--verbose',
            // Without the pieces of an answer, a long file is minutes of silence that look like a hang.
            '--include-partial-messages',
            // No terminal, no web, no settings, hooks or CLAUDE.md of the user, and the file tools stay
            // in the design folder, links included. Version 2.1.337 started nothing with these flags of what
            // was put into the home and the folder to try them: hooks, a plugin, MCP servers and a key helper.
            // No flag stops the hooks that an organization sends to its members, so a server for everybody
            // takes only personal accounts and has the kernel refuse other programs.
            '--restricted',
            // No MCP server but the one of this run.
            '--strict-mcp-config',
            '--tools',
            toolsFor(request.role, hosted),
            '--permission-mode',
            'acceptEdits',
            // Nobody can answer a question, so it counts as refused instead of waiting for ever.
            '--permission-prompts',
            'none',
            '--no-session-persistence',
            '--disable-slash-commands',
            // A conversation has as many turns as messages, and its rounds are counted here.
            ...(bridge ? await connect(bridge, scratch) : ['--max-turns', String(MAX_TURNS)]),
            ...(model ? ['--model', model] : []),
            '--effort',
            effort,
            '--append-system-prompt-file',
            file,
        ],
        ...(bridge ? { env: { CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0' } } : { input: openingMessage(request) }),
    };
}

/** The kinds of errors the tool reports, for a text that is not known. */
const ERROR_KINDS = new Map<unknown, FailureName>([
    ['authentication_failed', 'expired'],
    ['oauth_org_not_allowed', 'accountBlocked'],
    ['account_on_hold', 'accountBlocked'],
    ['billing_error', 'noCredit'],
    ['rate_limit', 'rateLimit'],
    ['overloaded', 'service'],
    ['server_error', 'service'],
    ['max_output_tokens', 'cutOff'],
]);

const RETRY_REASONS = new Map<unknown, string>([
    ['authentication_failed', 'Claude did not accept the sign-in'],
    ['rate_limit', 'Claude gets too many requests'],
    ['overloaded', 'Claude is overloaded'],
    ['server_error', 'Claude has a problem'],
]);

const count = (text: unknown) => (typeof text === 'string' ? text.split('\n').length : 0);

/** One line about a tool call for the activity log, as the other providers write it: never a path, a search or a content. */
function describe(name: string, input: CliEvent): { label: string; detail?: string } {

    const file = typeof input.file_path === 'string' ? basename(input.file_path).slice(0, 80) : 'a file';

    switch (name) {
        case 'Read':
            return { label: 'Read ' + file };
        case 'Write':
            return { label: 'Wrote ' + file, detail: count(input.content) ? count(input.content) + ' lines' : undefined };
        case 'Edit': {

            const [before, after] = [count(input.old_string), count(input.new_string)];

            return { label: 'Edited ' + file, detail: before && after ? '−' + before + ' +' + after + ' lines' : undefined };
        }

        case 'Glob':
            return { label: 'Looked for files' };
        case 'Grep':
            return { label: 'Searched the files' };
        default:
            return { label: 'Tried a tool that does not exist' };
    }
}

const isRecord = (value: unknown): value is CliEvent => typeof value === 'object' && value !== null;

const isText = (value: unknown) => typeof value === 'string' && value !== '';

const listOf = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);

const WRITERS = ['Write', 'Edit'];

type Call = { callId: string; tool: string; detail?: string; path: unknown };

function createReader({ request, cwd, model, bridge }: Job) {

    const calls = new Map<unknown, Call>();

    /** IDs of the calls that a rule refused. */
    const denied = new Set<unknown>();

    let tools: readonly unknown[] = WRITERS;

    let wrote = false;

    /** A change of the design was refused, not just something outside of it. */
    let refused = false;

    /** The last thing people saw was text, so more text starts a paragraph of its own. */
    let speaking = false;

    let errorKind: unknown;

    let answer: string | undefined;

    let ended: Ending | undefined;

    /** IDs of the answers that called tools. Each one is a round. */
    const rounds = new Set<unknown>();

    const isDesignChange = (tool: unknown, path: unknown) =>
        !request.role && WRITERS.some((name) => name === tool) && typeof path === 'string' && resolve(cwd, path).startsWith(cwd + sep);

    function* readAnswer(event: CliEvent): Generator<Shown> {

        const message = isRecord(event.message) ? event.message : {};

        // The tool puts its own error texts into an answer of this name. They are not words of the agent.
        if (message.model === '<synthetic>' || typeof event.error === 'string') {

            errorKind = event.error ?? errorKind;

            return;
        }

        for (const block of listOf(message.content)) {

            if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {

                yield { type: 'agent.message', message: (speaking ? '\n\n' : '') + block.text };
                speaking = true;
            }

            if (block.type === 'tool_use' && typeof block.name === 'string' && block.name) {

                rounds.add(message.id);
                speaking = false;

                // It runs here and is reported from here.
                if (block.name.startsWith(PREFIX)) continue;

                const input = isRecord(block.input) ? block.input : {};

                const { label, detail } = describe(block.name, input);

                const call = { callId: crypto.randomUUID(), tool: block.name.slice(0, 100) };

                calls.set(block.id, { ...call, detail, path: input.file_path });
                yield { ...call, type: 'agent.tool.started', label };
            }
        }
    }

    function* readResults(event: CliEvent): Generator<Shown> {

        const message = isRecord(event.message) ? event.message : {};

        for (const block of listOf(message.content)) {

            const call = block.type === 'tool_result' ? calls.get(block.tool_use_id) : undefined;

            if (!call) continue;
            calls.delete(block.tool_use_id);

            const { callId, tool, detail, path } = call;

            const success = block.is_error !== true;

            // A rule can also take a tool away as a whole.
            const forbidden = !success && (denied.has(block.tool_use_id) || (WRITERS.includes(tool) && !tools.includes(tool)));

            wrote ||= success && isDesignChange(tool, path);
            refused ||= forbidden && isDesignChange(tool, path);
            yield { callId, tool, type: 'agent.tool.completed', success, detail: success ? detail : forbidden ? 'Not allowed' : undefined };
        }
    }

    function* readNotice(event: CliEvent): Generator<Shown> {

        if (event.subtype === 'init' && Array.isArray(event.tools)) tools = event.tools;

        if (event.subtype === 'permission_denied') denied.add(event.tool_use_id);

        if (event.subtype === 'api_retry') {

            const attempt = Number.isInteger(event.attempt) && Number.isInteger(event.max_retries) ? ' (' + event.attempt + ' of ' + event.max_retries + ')' : '';

            yield {
                type: 'agent.progress',
                kind: 'status',
                message: (RETRY_REASONS.get(event.error) ?? 'Lost the connection to Claude') + '. Trying again' + attempt + '…',
            };
        }
    }

    function judge({ subtype, is_error, stop_reason, result, errors, permission_denials }: CliEvent): Ending {

        if (subtype === 'error_max_turns') return fail('stepLimit');

        if (subtype === 'error_max_budget_usd') return fail('spendLimit');

        // A failed request is a "success" with an error in it.
        if (subtype === 'success' && is_error !== true) {

            refused ||= listOf(permission_denials).some(({ tool_name, tool_input }) => isDesignChange(tool_name, isRecord(tool_input) ? tool_input.file_path : undefined));

            // The tool ends well even when it was not allowed to do anything. With tools of the host it did not need its own.
            return refused && !wrote && !bridge ? fail('writesDenied') : 'complete';
        }

        if (stop_reason === 'refusal') return fail('declined');

        const text = [result, ...(Array.isArray(errors) ? errors : [])].filter((part) => typeof part === 'string').join('\n');

        const kind = ERROR_KINDS.get(errorKind);

        return explain(text, { model }) ?? (errorKind === 'model_not_found' ? explain('unknown model', { model }) : undefined) ?? (kind ? fail(kind) : 'failed');
    }

    function* read(event: CliEvent): Generator<Shown> {

        switch (event.type) {
            case 'assistant':
                yield* readAnswer(event);
                break;
            case 'user':
                yield* readResults(event);
                break;
            case 'system':
                yield* readNotice(event);
                break;
            case 'stream_event': {

                const piece = isRecord(event.event) && event.event.type === 'content_block_start' ? event.event.content_block : undefined;

                const status = isRecord(piece) && piece.type === 'tool_use' && typeof piece.name === 'string' ? writingStatus[piece.name.replace(PREFIX, '')] : undefined;

                if (status) yield { type: 'agent.progress', kind: 'status', message: status };
                break;
            }

            case 'result':
                ended = judge(event);

                // Only the last message of the agent.
                if (typeof event.result === 'string') answer = event.result;
                break;
        }
    }

    return {
        read,
        answer: () => answer,
        ending: () => ended,
        rounds: () => rounds.size,
        /** The same conversation goes on. */
        resume() {

            ended = undefined;
            errorKind = undefined;
        },
    };
}

function createTalker(job: Job, send: (message: object) => void): Talker {

    const { read, answer, ending, rounds, resume } = createReader(job);

    const open = (text: string) => send({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });

    return {
        read,
        answer,
        ending,
        rounds,
        open,
        say(text) {

            resume();
            open(text);
        },
    };
}

export const CLAUDE_CODE: CliDefinition = {
    problems,
    version: /^(\d+\.\d+\.\d+\S*) \(Claude Code\)/m,
    // --permission-prompts none; everything else here is older.
    oldest: '2.1.259',
    folders: ['.local/bin', '.claude/local'],
    // Where it keeps its own files, and the certificate of a company network.
    keep: ['CLAUDE_CONFIG_DIR', 'NODE_EXTRA_CA_CERTS'],
    set: {
        DISABLE_AUTOUPDATER: '1',
        // What the user told their own Claude Code must not steer the designs.
        CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    },
    signIn: {
        args: ['auth', 'status'],
        // The rest of the answer names the account.
        read: ({ output }) => {

            const answer = /"loggedIn":\s*(true|false)/.exec(output)?.[1];

            return answer === undefined ? undefined : answer === 'true';
        },
    },
    login: {
        args: ['auth', 'login', '--claudeai'],
        hosts: ['claude.ai', 'claude.com', 'anthropic.com'],
        asksForCode: true,
        // Each one that waits takes about 126 MB of memory.
        timeoutMs: 5 * 60_000,
        folder: '.claude',
        // On Linux. A Mac has it in the keychain instead.
        file: '.credentials.json',
        holds: ({ claudeAiOauth: signIn }) => isRecord(signIn) && (isText(signIn.refreshToken) || isText(signIn.accessToken)),
        isPersonal: ({ claudeAiOauth: signIn }) => isRecord(signIn) && PERSONAL.some((plan) => plan === signIn.subscriptionType),
    },
    models: MODELS,
    model: 'opus',
    launch,
    reader: createReader,
    talker: createTalker,
    toolName: (name) => PREFIX + name,
};

export const $$claudeCode = defineTool(CLAUDE_CODE);
