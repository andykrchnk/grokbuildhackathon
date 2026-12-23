import { access, constants } from 'node:fs/promises';

import { z } from 'zod';

import { $$claude, $$grok, type AgentProvider } from '@repo/agent';

import type { ServerProvider } from './connections.ts';
import type { GrokSetup, ServerGrok } from './grok-host.ts';

type Env = Readonly<Record<string, string | undefined>>;

/** `runAs`: the system user for the Grok Build CLI; absent means the one of this program. `runtime`: the program it shares with everybody. */
export function createAgentProvider(env: Env, { runAs, runtime }: Pick<GrokSetup, 'runAs' | 'runtime'> = {}): AgentProvider | undefined {

    switch (env.AGENT_PROVIDER) {
        case undefined:
        case 'disabled':
            return undefined;
        case 'grok': {

            const executable = env.GROK_BIN;

            if (!executable) throw new Error('Grok requires GROK_BIN');

            const model = env.GROK_MODEL?.trim() || undefined;

            // Grok's default effort reasons for minutes before its first write, and
            // until then the user sees nothing. `low` writes the first files within
            // seconds; set the variable to override.
            const effort = z
                .enum(['low', 'medium', 'high', 'xhigh'])
                .default('low')
                .parse(env.GROK_REASONING_EFFORT || undefined);

            if (env.GROK_LOGIN_HOME !== undefined) return $$grok.create({ executable, model, effort, loginHome: env.GROK_LOGIN_HOME, runtime, runAs });

            const apiKey = env.XAI_API_KEY?.trim();

            if (!apiKey) throw new Error('Set GROK_LOGIN_HOME for local OAuth or XAI_API_KEY for API access');

            return $$grok.create({ executable, model, effort, apiKey, runtime, runAs });
        }

        case 'claude': {

            const apiKey = env.ANTHROPIC_API_KEY?.trim();

            if (!apiKey) throw new Error('Claude requires ANTHROPIC_API_KEY');

            const model = env.CLAUDE_MODEL?.trim() || undefined;

            const effort = z
                .enum(['low', 'medium', 'high', 'xhigh', 'max'])
                .default('medium')
                .parse(env.CLAUDE_EFFORT || undefined);

            return $$claude.create({ apiKey, model, effort });
        }

        default:
            throw new Error('Unsupported AGENT_PROVIDER');
    }
}

/** The provider the environment sets up for the server, with what the app shows about it. */
export function readServerProvider(env: Env, host: Pick<GrokSetup, 'runAs' | 'runtime'> = {}): ServerProvider | undefined {

    const provider = createAgentProvider(env, host);

    if (!provider) return undefined;

    if (env.AGENT_PROVIDER === 'claude') return { id: 'anthropic', provider, model: env.CLAUDE_MODEL?.trim() || undefined };

    const executable = env.GROK_BIN ?? '';

    const loginHome = env.GROK_LOGIN_HOME;

    return {
        id: 'grok-build',
        provider,
        model: env.GROK_MODEL?.trim() || undefined,
        setup: loginHome === undefined ? undefined : { executable, loginHome, ...host },
        // The page asks often, so this only looks at files.
        async problem() {

            const installed = await access(executable, constants.X_OK).then(
                () => true,
                () => false,
            );

            if (!installed) return $$grok.problem('cli_missing', { executable });

            if (loginHome === undefined || (await $$grok.status({ loginHome })).signedIn) return undefined;

            return $$grok.problem('not_signed_in', { executable, loginHome });
        },
    };
}

/**
 * The same on a server others use too. What they write reaches a CLI with file tools there, so
 * it never runs as the system user of the server, who can read every setting and sign-in.
 */
export async function readHostedProvider(env: Env, grok: Pick<ServerGrok, 'operatorUser'> & Partial<Pick<ServerGrok, 'runtime'>>): Promise<ServerProvider | undefined> {

    if (env.AGENT_PROVIDER !== 'grok') return readServerProvider(env);

    // A missing setting is named first.
    createAgentProvider(env);

    const runAs = await grok.operatorUser(env.GROK_LOGIN_HOME).catch((error: unknown) => {

        throw new Error('AGENT_PROVIDER=grok does not work on this server: ' + (error instanceof Error ? error.message : 'unknown error'), { cause: error });
    });

    return readServerProvider(env, { runAs, runtime: await grok.runtime?.() });
}
