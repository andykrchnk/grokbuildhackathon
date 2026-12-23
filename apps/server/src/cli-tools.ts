import { $$antigravity, $$claudeCode, $$codex, $$grok, type CliTool } from '@repo/agent';
import type { CliId, ProviderId } from '@repo/types';

// The command line tools, by the provider they stand for. What is true for all of them is written
// once, against this table.

export const TOOLS: Readonly<Record<CliId, CliTool>> = { 'grok-build': $$grok, 'claude-code': $$claudeCode, codex: $$codex, antigravity: $$antigravity };

export function isCli(id: ProviderId): id is CliId {

    return Object.hasOwn(TOOLS, id);
}

/**
 * The tools that work for nobody but the person who runs TendonAI, in the order they are offered. That
 * person signed them in with the tool itself, and the terms behind the sign-in allow no other user.
 * Grok Build is not one of them: every user of a server can sign in to it with an account of their own.
 */
export const OWN_TOOLS = ['claude-code', 'codex', 'antigravity'] as const satisfies readonly CliId[];
export type OwnToolId = (typeof OWN_TOOLS)[number];

export function isOwnTool(id: ProviderId): id is OwnToolId {

    return OWN_TOOLS.some((tool) => tool === id);
}
