import { spawn } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';

import type { AgentEvent, AgentRequest } from '@repo/types';

import { $$grokAuth } from './grok-auth.ts';

import type { AgentProvider } from './index.ts';

type GrokOptions = {
    executable: string;
    model?: string;
    effort?: 'low' | 'medium' | 'high' | 'xhigh';
    timeoutMs?: number;
} & ({ loginHome: string; apiKey?: never } | { apiKey: string; loginHome?: never });

function create({ executable, model, effort, loginHome, apiKey, timeoutMs = 300_000 }: GrokOptions): AgentProvider {

    if (!isAbsolute(executable)) throw new Error('Grok requires an absolute executable path');

    if (loginHome !== undefined && !isAbsolute(loginHome)) throw new Error('GROK_LOGIN_HOME must be absolute');

    const active = new Map<string, AbortController>();

    async function* run(request: AgentRequest): AsyncGenerator<AgentEvent> {

        const { sessionId, experimentId, workspace, instructions, task, previousIterations, message } = request;

        if (active.has(sessionId)) throw new Error('Duplicate Grok session');

        const controller = new AbortController();

        active.set(sessionId, controller);

        const base = () => ({ sessionId, experimentId, eventId: crypto.randomUUID(), timestamp: new Date().toISOString() });

        let home: string | undefined;

        try {

            home = await mkdtemp(join(tmpdir(), 'grok-home-'));

            const cwd = await realpath(workspace);

            const prompt = join(home, 'prompt.txt');

            await writeFile(
                prompt,
                JSON.stringify({
                    task,
                    message: message === task.requirements ? undefined : message,
                    previousIterations: previousIterations.length ? previousIterations : undefined,
                }),
                { mode: 0o600 },
            );
            controller.signal.throwIfAborted();

            const child = spawn(
                executable,
                [
                    '--prompt-file',
                    prompt,
                    ...(model ? ['--model', model] : []),
                    ...(effort ? ['--reasoning-effort', effort] : []),
                    '--rules',
                    request.role === 'reviewer' || request.role === 'planner' || request.role === 'repair' || request.role === 'sketch'
                        ? instructions
                        : request.role === 'observer'
                          ? instructions + ' Read ' + join(cwd, 'preview.png') + ' first.'
                          : instructions +
                            (request.visualReview
                                ? ' First use Read on ' + join(cwd, 'preview.png') + ' to see the rendered design. Only edit '
                                : ' Use the built-in write tool directly for edits. Use the requested sketch files if instructed. Final source files are ') +
                            join(cwd, 'design.ts') +
                            ' and ' +
                            join(cwd, 'assembly.json') +
                            '.',
                    '--cwd',
                    cwd,
                    '--output-format',
                    'streaming-json',
                    // Grok 2.0.21's `strict` profile denies every Write in the
                    // workspace ("Blocked by permissions configuration"), so no
                    // design file was ever written. `enabled` keeps the sandbox on
                    // and lets the agent write inside its working directory.
                    '--sandbox',
                    'enabled',
                    '--tools',
                    request.role ? 'Read' : 'Read,Write,Edit',
                    '--disallowed-tools',
                    'search_tool,use_tool',
                    ...(request.role ? ['--deny', 'Write', '--deny', 'Edit'] : ['--allow', 'Write', '--allow', 'Edit']),
                    '--deny',
                    'Bash',
                    '--permission-mode',
                    'acceptEdits',
                    '--no-memory',
                    '--no-subagents',
                    '--disable-web-search',
                    '--max-turns',
                    '18',
                ],
                {
                    cwd,
                    env: {
                        HOME: loginHome ?? home,
                        PATH: '/usr/bin:/bin',
                        GROK_DISABLE_AUTOUPDATER: '1',
                        GROK_MANAGED_MCPS_ENABLED: 'false',
                        GROK_MANAGED_MCP_GATEWAY_TOOLS_ENABLED: 'false',
                        GROK_CURSOR_MCPS_ENABLED: 'false',
                        GROK_CLAUDE_MCPS_ENABLED: 'false',
                        GROK_CODEX_MCPS_ENABLED: 'false',
                        ...(apiKey === undefined ? {} : { XAI_API_KEY: apiKey }),
                    },
                    stdio: ['ignore', 'pipe', 'ignore'],
                },
            );

            const exited = new Promise<boolean>((resolve) => {

                child.once('error', () => resolve(false));
                child.once('close', (code) => resolve(code === 0));
            });

            const stop = () => {

                child.kill('SIGKILL');
            };

            controller.signal.addEventListener('abort', stop, { once: true });

            const timeout = setTimeout(() => controller.abort(new DOMException('Grok timed out', 'TimeoutError')), timeoutMs);

            const calls = new Map<string, { callId: string; tool: string }>();

            let complete = false;

            try {

                const lines = createInterface({ input: child.stdout });

                yield { ...base(), type: 'agent.started' };

                for await (const line of lines) {

                    if (!line.trim()) continue;

                    const event: unknown = JSON.parse(line);

                    if (!event || typeof event !== 'object' || !('type' in event)) throw new Error('Invalid Grok event');

                    // Never forward reasoning, raw tool arguments, outputs or provider diagnostics.
                    switch (event.type) {
                        case 'text':
                            if (!('data' in event) || typeof event.data !== 'string') throw new Error('Invalid Grok message');
                            yield { ...base(), type: 'agent.message', message: event.data };
                            break;
                        case 'tool_call':
                            if ('toolCallId' in event && typeof event.toolCallId === 'string' && 'toolName' in event && typeof event.toolName === 'string') {

                                const call = { callId: crypto.randomUUID(), tool: event.toolName };

                                calls.set(event.toolCallId, call);
                                yield { ...base(), ...call, type: 'agent.tool.started' };
                            }

                            break;
                        case 'tool_call_update':
                            if ('toolCallId' in event && typeof event.toolCallId === 'string' && 'status' in event && (event.status === 'completed' || event.status === 'failed')) {

                                const call = calls.get(event.toolCallId);

                                if (call) {

                                    calls.delete(event.toolCallId);
                                    yield { ...base(), ...call, type: 'agent.tool.completed', success: event.status === 'completed' };
                                }
                            }

                            break;
                        case 'end':
                            complete = 'stopReason' in event && event.stopReason === 'end_turn';
                            break;
                        case 'error':
                            throw new Error('Grok reported an error');
                    }
                }

                const success = await exited;

                controller.signal.throwIfAborted();

                if (!success || !complete) throw new Error('Grok session did not finish');
            } finally {

                clearTimeout(timeout);

                if (child.exitCode === null && !child.signalCode) stop();
                await exited;
            }
        } finally {

            active.delete(sessionId);

            if (home) await rm(home, { recursive: true, force: true });
        }
    }

    async function cancel(sessionId: string) {

        active.get(sessionId)?.abort();
    }

    return { run, cancel };
}

export const $$grok = { create, status: $$grokAuth.status, login: $$grokAuth.login } as const;
