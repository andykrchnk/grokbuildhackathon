import { z } from 'zod';

import { $$claude, $$grok, type AgentProvider } from '@repo/agent';

export function createAgentProvider(env: Readonly<Record<string, string | undefined>>): AgentProvider | undefined {

    switch (env.AGENT_PROVIDER) {
        case undefined:
        case 'disabled':
            return undefined;
        case 'grok': {

            const executable = env.GROK_BIN;

            if (!executable) throw new Error('Grok requires GROK_BIN');

            const model = env.GROK_MODEL?.trim() || undefined;

            // Grok's default effort spends the whole 300 s run reasoning before its
            // first write, so a chat request times out with nothing built. `low`
            // writes the first files within seconds; set the variable to override.
            const effort = z
                .enum(['low', 'medium', 'high', 'xhigh'])
                .default('low')
                .parse(env.GROK_REASONING_EFFORT || undefined);

            if (env.GROK_LOGIN_HOME !== undefined) return $$grok.create({ executable, model, effort, loginHome: env.GROK_LOGIN_HOME });

            const apiKey = env.XAI_API_KEY?.trim();

            if (!apiKey) throw new Error('Set GROK_LOGIN_HOME for local OAuth or XAI_API_KEY for API access');

            return $$grok.create({ executable, model, effort, apiKey });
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
