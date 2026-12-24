import { join } from 'node:path';

import { confine } from './cli-barrier.ts';
import { prepareFolder } from './cli-process.ts';

import type { RunAs } from './index.ts';

type Surroundings = {
    apiKey?: string;
    /** The unpacked program that everybody shares; without it, the CLI for macOS unpacks one of 350 MB into the home. */
    runtime?: string;
};

/** The whole environment of the CLI: none of the server's secrets, and none of the user's own Grok extras. */
export function environment(home: string, { apiKey, runtime }: Surroundings = {}): Record<string, string> {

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
        ...(runtime === undefined ? {} : { GROK_AGENT_HOST_RUNTIME_DIR: runtime }),
        ...(apiKey === undefined ? {} : { XAI_API_KEY: apiKey }),
    };
}

/**
 * The user of the CLI on a server, for whom the kernel refuses other programs: a team can send its members settings
 * with hooks and MCP servers. The CLI reads and writes files itself and needs none for a design.
 */
export const confined = (runAs: RunAs | undefined, executable: string) => runAs && confine(runAs, executable);

/** Makes sure that the CLI can keep its sign-in in the given home. */
export const prepareHome = (loginHome: string, runAs?: RunAs) => prepareFolder(join(loginHome, '.grok'), runAs);
