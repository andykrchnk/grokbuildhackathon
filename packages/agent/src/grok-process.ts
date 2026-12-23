import { mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { give } from './cli-process.ts';

import type { RunAs } from './index.ts';

/** The whole environment of the CLI: none of the server's secrets, and none of the user's own Grok extras. */
export function environment(home: string, apiKey?: string): Record<string, string> {

    return {
        HOME: home,
        PATH: '/usr/bin:/bin',
        GROK_DISABLE_AUTOUPDATER: '1',
        GROK_MANAGED_MCPS_ENABLED: 'false',
        GROK_MANAGED_MCP_GATEWAY_TOOLS_ENABLED: 'false',
        GROK_CURSOR_MCPS_ENABLED: 'false',
        GROK_CLAUDE_MCPS_ENABLED: 'false',
        GROK_CODEX_MCPS_ENABLED: 'false',
        // With the user's real home, their personal rules, skills and hooks would steer the designs.
        GROK_CURSOR_RULES_ENABLED: 'false',
        GROK_CURSOR_AGENTS_ENABLED: 'false',
        GROK_CURSOR_SKILLS_ENABLED: 'false',
        GROK_CURSOR_HOOKS_ENABLED: 'false',
        GROK_CLAUDE_RULES_ENABLED: 'false',
        GROK_CLAUDE_AGENTS_ENABLED: 'false',
        GROK_CLAUDE_SKILLS_ENABLED: 'false',
        GROK_CLAUDE_HOOKS_ENABLED: 'false',
        // Workflows bring a tool that runs scripts.
        GROK_WORKFLOWS: '0',
        ...(apiKey === undefined ? {} : { XAI_API_KEY: apiKey }),
    };
}

/** Makes sure that the CLI can keep its sign-in in the given home. */
export async function prepareHome(loginHome: string, runAs?: RunAs) {

    const folder = join(loginHome, '.grok');

    const created = await mkdir(folder, { recursive: true, mode: 0o700 });

    if (!runAs) return;

    // An operator who signed in as root leaves files that the unprivileged user cannot read.
    if (created) await give(created, runAs);
    else if ((await stat(folder)).uid !== runAs.uid) await give(folder, runAs);
}
