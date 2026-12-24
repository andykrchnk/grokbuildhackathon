import { $$antigravity, $$claudeCode, $$codex, $$grok, type CliTool } from '@repo/agent';
import type { CliId, ProviderId } from '@repo/types';

// The command line tools, by the provider they stand for. What is true for all of them is written
// once, against this table.

export const TOOLS: Readonly<Record<CliId, CliTool>> = { 'grok-build': $$grok, 'claude-code': $$claudeCode, codex: $$codex, antigravity: $$antigravity };

export function isCli(id: ProviderId): id is CliId {

    return Object.hasOwn(TOOLS, id);
}

/**
 * The tools that can be the ones of the person who runs TendonAI, in the order they are offered. That person signed
 * them in with the tool itself, and then they work for nobody else.
 * Grok Build is not one of them: every user of a server can sign in to it with an account of their own.
 */
export const OWN_TOOLS = ['claude-code', 'codex', 'antigravity'] as const satisfies readonly CliId[];
export type OwnToolId = (typeof OWN_TOOLS)[number];

/** The ones that USER_TOOLS can name. Every user of a server then signs in to them with an account of their own, as to Grok Build. */
export const USER_TOOLS = ['claude-code', 'codex'] as const satisfies readonly OwnToolId[];
export type UserToolId = (typeof USER_TOOLS)[number];

/** The tools that can have a home folder for each user of a server. */
export const HOME_TOOLS = ['grok-build', ...USER_TOOLS] as const satisfies readonly CliId[];
export type HomeToolId = (typeof HOME_TOOLS)[number];

/**
 * Tells whose sign-in a tool works with. The same tool belongs to the person who runs TendonAI in one place and to
 * everybody in another. `userTools`: the ones that every user signs in to here.
 */
export function sortTools(userTools: readonly UserToolId[] = []) {

    const userTool = (id: ProviderId) => userTools.find((tool) => tool === id);

    return {
        /** The tool when it is the one of the person who runs TendonAI. */
        ownTool: (id: ProviderId) => (userTool(id) ? undefined : OWN_TOOLS.find((tool) => tool === id)),
        /** The tool when it is one that only USER_TOOLS gives to everybody. */
        userTool,
        /** The tool when each user signs in to it in the app. */
        homeTool: (id: ProviderId): HomeToolId | undefined => (id === 'grok-build' ? id : userTool(id)),
    };
}
