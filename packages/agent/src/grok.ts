import { realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

import type { AgentModel, AgentRequest } from '@repo/types';

import { createRunner, sessionRules, type CliEvent, type Ending, type Limits, type Reader, type Shown } from './cli-run.ts';
import { openingMessage } from './files.ts';
import { closedPaths } from './grok-access.ts';
import { login, status } from './grok-auth.ts';
import { check, find, inspect, prove } from './grok-cli.ts';
import { explain, fail, problem, problems, type FailureName } from './grok-problems.ts';
import { confined, environment, prepareHome } from './grok-process.ts';
import { shareRuntime } from './grok-runtime.ts';

import type { AgentError } from './agent-error.ts';
import type { AgentProvider, CliTool, RunAs } from './index.ts';

type GrokOptions = {
    executable: string;
    model?: string;
    effort?: 'low' | 'medium' | 'high' | 'xhigh';
    /** What the model switch offers, from `check`. */
    models?: readonly AgentModel[];
    /** From `shareRuntime`. */
    runtime?: string;
    runAs?: RunAs;
} & Limits &
    ({ loginHome: string; apiKey?: never } | { apiKey: string; loginHome?: never });

const MAX_TURNS = 18;

// The guide says that more may come; an unknown one is not a success.
const STOP_REASONS = new Map<string, FailureName>([
    ['max_tokens', 'cutOff'],
    ['max_turn_requests', 'stepLimit'],
    ['refusal', 'declined'],
    ['cancelled', 'interrupted'],
    ['hook_blocked', 'hook'],
    ['hook_stopped', 'hook'],
]);

type Task = { prompt: string; cwd: string; home: string; model?: string; effort?: string };

function runArguments(request: AgentRequest, { prompt, cwd, home, model, effort }: Task) {

    const reads = Boolean(request.role);

    return [
        '--prompt-file',
        prompt,
        ...(model ? ['--model', model] : []),
        ...(effort ? ['--reasoning-effort', effort] : []),
        '--rules',
        sessionRules(request, cwd),
        '--cwd',
        cwd,
        '--output-format',
        'streaming-json',
        // The rules below keep the file tools in the design folder, and no tool can start a program.
        // With a sandbox of Grok 2.0.21 on top, the CLI does not start with that many rules, and on
        // Linux it needs a program that containers rarely allow.
        '--sandbox',
        'off',
        // The IDs from the CLI's guide. A name it does not know, such as `Edit`, would leave every tool available.
        '--tools',
        reads ? 'read_file' : 'read_file,write,search_replace',
        // The tools for MCP servers stay available unless they are named here. The CLI calls them
        // differently when it is signed in, and skips the names that it does not have.
        '--disallowed-tools',
        'search_tool,use_tool,CallMcpTool,GetMcpTools,ListMcpResources,FetchMcpResource,run_terminal_cmd,Execute',
        ...(reads ? ['--deny', 'Write', '--deny', 'Edit'] : ['--allow', 'Write', '--allow', 'Edit']),
        // The file tools get no further than the design, whatever the sandbox allows.
        ...['Bash', 'MCPTool', 'WebFetch', 'WebSearch', ...closedPaths(cwd, home).flatMap((path) => ['Read(' + path + ')', 'Edit(' + path + ')'])].flatMap((rule) => [
            '--deny',
            rule,
        ]),
        '--permission-mode',
        'acceptEdits',
        '--no-memory',
        '--no-plan',
        '--no-subagents',
        '--disable-web-search',
        '--max-turns',
        String(MAX_TURNS),
    ];
}

function createReader(explain: (text: string) => AgentError | undefined): Reader {

    const calls = new Map<string, { callId: string; tool: string }>();

    let stopReason: string | undefined;

    // The CLI says so first and then still writes its last answer.
    let outOfTurns = false;

    let reported: Ending | undefined;

    // What the model says after a step is a paragraph of its own.
    let spoken = false;

    let isNew = false;

    /** What the model said since its last step. */
    let answer = '';

    function* read(event: CliEvent): Generator<Shown> {

        // Never forward reasoning, raw tool arguments, outputs or provider diagnostics.
        switch (event.type) {
            case 'text':
                if (typeof event.data === 'string' && event.data) {

                    yield { type: 'agent.message', message: (isNew ? '\n\n' : '') + event.data };
                    answer = (isNew ? '' : answer) + event.data;
                    spoken = true;
                    isNew = false;
                }

                break;
            case 'tool_call':
                if (typeof event.toolCallId === 'string' && typeof event.toolName === 'string' && event.toolName) {

                    const call = { callId: crypto.randomUUID(), tool: event.toolName };

                    calls.set(event.toolCallId, call);
                    isNew = spoken;
                    yield { ...call, type: 'agent.tool.started' };
                }

                break;
            case 'tool_call_update':
                if (typeof event.toolCallId === 'string' && (event.status === 'completed' || event.status === 'failed')) {

                    const call = calls.get(event.toolCallId);

                    if (call) {

                        calls.delete(event.toolCallId);
                        yield { ...call, type: 'agent.tool.completed', success: event.status === 'completed' };
                    }
                }

                break;
            case 'max_turns_reached':
                outOfTurns = true;
                break;
            case 'end':
                stopReason = String(event.stopReason);
                break;
            case 'error':
                reported = explain(typeof event.message === 'string' ? event.message : '') ?? 'failed';
                break;
        }
    }

    function ending(left = false): Ending | undefined {

        if (reported) return reported;

        if (outOfTurns && (stopReason || left)) return fail('stepLimit');

        if (!stopReason) return undefined;

        return stopReason === 'end_turn' ? 'complete' : fail(STOP_REASONS.get(stopReason) ?? 'failed');
    }

    return { read, answer: () => answer, ending };
}

function create({ executable, model, effort, models, loginHome, apiKey, runtime, runAs, ...limits }: GrokOptions): AgentProvider {

    if (!isAbsolute(executable)) throw fail('wrongPath');

    if (loginHome !== undefined && !isAbsolute(loginHome)) throw fail('wrongHome');

    const runner = createRunner({
        ...limits,
        executable,
        problems,
        model,
        runAs: confined(runAs, executable),
        explain: (text, chosen) => explain(text, { apiKey, model: chosen }),
        reader: ({ model: chosen }) => createReader((text) => explain(text, { apiKey, model: chosen })),
        async launch({ request, cwd, scratch, model: chosen }) {

            const prompt = join(scratch, 'prompt.txt');

            await writeFile(prompt, openingMessage(request), { mode: 0o600 });

            const home = loginHome ?? scratch;

            return { args: runArguments(request, { prompt, cwd, home: await realpath(home), model: chosen, effort }), env: environment(home, { apiKey, runtime }) };
        },
        async prepare(user) {

            if (loginHome !== undefined) await prepareHome(loginHome, user).catch(() => Promise.reject(fail('wrongHome')));
        },
    });

    // Free of charge: a real request would start a whole agent session.
    async function probe(signal?: AbortSignal) {

        const { signedIn, ids } = await inspect({ executable, loginHome, apiKey, runtime, runAs }, signal);

        if (!signedIn) throw fail(apiKey === undefined ? 'signedOut' : 'keyRefused');

        // The list names a model once, but it can also be chosen with settings, as in grok-4.7-low or grok-4.7[fast=true].
        if (model && ids.length && !ids.some((id) => model === id || model.startsWith(id + '-') || model.startsWith(id + '['))) throw fail('namedModel', model);
    }

    return { models, ...runner, probe };
}

const tool = { find, check, status, login, problem, create, prove } as const satisfies CliTool;

export const $$grok = { ...tool, shareRuntime } as const;
