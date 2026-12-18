import { z } from 'zod';

import { $$grok, type AgentProvider } from '@repo/agent';

export function createAgentProvider(env: Readonly<Record<string, string | undefined>>): AgentProvider | undefined {

    switch (env.AGENT_PROVIDER) {
        case undefined:
        case 'disabled':
            return undefined;
        case 'grok': {

            const executable = env.GROK_BIN;

            if (!executable) throw new Error('Grok requires GROK_BIN');

            const model = env.GROK_MODEL?.trim() || undefined;

            const effort = z.enum(['low', 'medium', 'high', 'xhigh']).optional().parse(env.GROK_REASONING_EFFORT);

            if (env.GROK_LOGIN_HOME !== undefined) return $$grok.create({ executable, model, effort, loginHome: env.GROK_LOGIN_HOME });

            const apiKey = env.XAI_API_KEY?.trim();

            if (!apiKey) throw new Error('Set GROK_LOGIN_HOME for local OAuth or XAI_API_KEY for API access');

            return $$grok.create({ executable, model, effort, apiKey });
        }

        default:
            throw new Error('Unsupported AGENT_PROVIDER');
    }
}
