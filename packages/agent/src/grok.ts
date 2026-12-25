import { realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

import type { AgentModel, AgentRequest } from '@repo/types';

import { createRunner, type CliEvent, type Ending, type Limits, type Reader, type Shown } from './cli-run.ts';
import { openingMessage } from './files.ts';
import { limitArguments } from './grok-access.ts';
import { login, status } from './grok-auth.ts';
import { check, find, inspect, prove } from './grok-cli.ts';
import { endingOf, explain, fail, problem, problems } from './grok-problems.ts';
import { confined, environment, prepareHome } from './grok-process.ts';
import { shareRuntime } from './grok-runtime.ts';
import { createTalker, TALK_ENVIRONMENT, talkArguments, talkName } from './grok-talk.ts';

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

type Task = { prompt: string; rules: string; cwd: string; home: string; model?: string; effort?: string };

function runArguments(request: AgentRequest, { prompt, rules, cwd, home, model, effort }: Task) {

    return [
        '--prompt-file',
        prompt,
        ...(model ? ['--model', model] : []),
        ...(effort ? ['--reasoning-effort', effort] : []),
        '--rules',
        rules,
        '--cwd',
        cwd,
        '--output-format',
        'streaming-json',
        ...limitArguments({ cwd, home, reads: Boolean(request.role) }),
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

        return stopReason ? endingOf(stopReason) : undefined;
    }

    return { read, answer: () => answer, ending };
}

function create({ executable, model, effort, models, loginHome, apiKey, runtime, runAs, ...limits }: GrokOptions): AgentProvider {

    if (!isAbsolute(executable)) throw fail('wrongPath');

    if (loginHome !== undefined && !isAbsolute(loginHome)) throw fail('wrongHome');

    // Its conversations need the sign-in of a person. A key only works for single prompts.
    const hostTools = loginHome !== undefined;

    const runner = createRunner({
        ...limits,
        executable,
        problems,
        model,
        runAs: confined(runAs, executable),
        explain: (text, chosen) => explain(text, { apiKey, model: chosen }),
        reader: ({ model: chosen }) => createReader((text) => explain(text, { apiKey, model: chosen })),
        talker: hostTools ? (job, send) => createTalker(job, send, (text) => explain(text, { model: job.model }), { effort }) : undefined,
        toolName: talkName,
        describesTools: true,
        picturesInFiles: true,
        async launch({ request, rules, cwd, scratch, model: chosen, bridge }) {

            const home = loginHome ?? scratch;

            const env = environment(home, { apiKey, runtime });

            if (bridge)
                return { args: talkArguments({ cwd, home: await realpath(home), reads: Boolean(request.role), model: chosen, effort }), env: { ...env, ...TALK_ENVIRONMENT } };

            const prompt = join(scratch, 'prompt.txt');

            await writeFile(prompt, openingMessage(request), { mode: 0o600 });

            return { args: runArguments(request, { prompt, rules, cwd, home: await realpath(home), model: chosen, effort }), env };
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

    return { hostTools, ownProcess: true, models, ...runner, probe };
}

const tool = { find, check, status, login, problem, create, prove } as const satisfies CliTool;

export const $$grok = { ...tool, shareRuntime } as const;
