import { z } from 'zod';

import { ActivityEntryZod } from './activity.ts';
import { AdditionZod, CHAT_MESSAGE_MAX } from './addition.ts';
import { IdentifierZod, ModelIdZod } from './common.ts';
import { TeamMemberZod, TeamSetupZod } from './team.ts';

// A named design: the project shown on the home screen and in the switcher. It links to
// a harness experiment once engineering inputs exist; a name alone is valid.

/** Longest design name, in characters after trimming. */
export const DESIGN_NAME_MAX = 80;

export const DesignNameZod = z.string().trim().min(1, 'Name the design.').max(DESIGN_NAME_MAX, `Use at most ${DESIGN_NAME_MAX} characters.`);

/** What an unnamed design is called until its first prompt gives it a name. */
export const UNNAMED_DESIGN = 'New project';

export const DesignRecordZod = z.object({
    id: IdentifierZod,
    name: DesignNameZod,
    /** True while the name is a placeholder that the first prompt will replace. */
    unnamed: z.literal(true).optional(),
    experimentId: IdentifierZod.optional(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
});
export type DesignRecord = z.infer<typeof DesignRecordZod>;

/** Without a name the design gets one from its first prompt. */
export const DesignCreateInputZod = z.object({ name: DesignNameZod.optional() });
export type DesignCreateInput = z.input<typeof DesignCreateInputZod>;

export const DesignIdInputZod = z.object({ designId: IdentifierZod });
export type DesignIdInput = z.infer<typeof DesignIdInputZod>;

export const DesignRenameInputZod = DesignIdInputZod.extend({ name: DesignNameZod });
export type DesignRenameInput = z.input<typeof DesignRenameInputZod>;

// Chat messages are stored one document per message, ordered by a server key.
// Only safe references to tool calls are kept: no raw arguments or results.

export const ChatToolRefZod = z.object({
    callId: z.string().min(1).max(200),
    tool: z.string().min(1).max(100),
    status: z.enum(['active', 'complete', 'error']),
    files: z.array(z.string().max(500)).max(50).optional(),
    command: z.string().max(2000).optional(),
});
export type ChatToolRef = z.infer<typeof ChatToolRefZod>;

export const ChatMessageStatusZod = z.enum(['pending', 'streaming', 'complete', 'failed', 'cancelled']);
export type ChatMessageStatus = z.infer<typeof ChatMessageStatusZod>;

/** One direction the design could take next, ready to send as a prompt. */
export const SuggestionZod = z.object({
    kind: z.enum(['improve', 'extend', 'test', 'fix', 'material']),
    /** A few words for the button. */
    title: z.string().trim().min(1).max(60),
    /** The full request the button puts into the composer. */
    prompt: z.string().trim().min(1).max(600),
});
export type Suggestion = z.infer<typeof SuggestionZod>;

export const ChatMessageZod = z.object({
    id: IdentifierZod,
    designId: IdentifierZod,
    /** Agent session (run) the message belongs to; absent until dispatched. */
    sessionId: IdentifierZod.optional(),
    role: z.enum(['user', 'assistant']),
    content: z.string(),
    /** Server ordering key, strictly increasing per design. */
    seq: z.int().nonnegative(),
    status: ChatMessageStatusZod,
    tools: z.array(ChatToolRefZod).default([]),
    /** Everything the run did, in order; absent on user messages and older replies. */
    activity: z.array(ActivityEntryZod).optional(),
    /** The agents that worked on it together, lead first; absent when one agent did it all. */
    team: z.array(TeamMemberZod).optional(),
    /** What the user added while the run worked, in order; absent when there was nothing. */
    additions: z.array(AdditionZod).optional(),
    /** Why the run failed. */
    reason: z.string().optional(),
    /** Where the design could go next, written for the finished reply. */
    suggestions: z.array(SuggestionZod).optional(),
    /** When the run ended; `updatedAt` also moves when suggestions arrive. */
    finishedAt: z.iso.datetime().optional(),
    /** Iteration index the run produced, when it produced one. */
    iterationIndex: z.int().nonnegative().optional(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
});
export type ChatMessage = z.infer<typeof ChatMessageZod>;

export const SendMessageInputZod = z.object({
    designId: IdentifierZod,
    /** Client-generated ID of the user message; retries with the same ID are idempotent. */
    clientMessageId: IdentifierZod,
    message: z.string().trim().min(1).max(CHAT_MESSAGE_MAX),
    /** The design agent's model for this run; absent means the provider's default. */
    model: ModelIdZod.optional(),
    /** The lead brings in specialists for this run even when it would build alone. */
    team: z.boolean().optional(),
    /** Who is in that team. Without them the lead chooses. */
    agents: TeamSetupZod.optional(),
});
export type SendMessageInput = z.infer<typeof SendMessageInputZod>;

export const AddToRunInputZod = z.object({
    designId: IdentifierZod,
    /** Client-generated ID of what the user adds; retries with the same ID are idempotent. */
    additionId: IdentifierZod,
    message: z.string().trim().min(1).max(CHAT_MESSAGE_MAX),
});
export type AddToRunInput = z.infer<typeof AddToRunInputZod>;

/** Whether the run takes it. One that is about to end or belongs to somebody else does not, so the message becomes the next request. */
export const AddToRunResultZod = z.object({ accepted: z.boolean() });
export type AddToRunResult = z.infer<typeof AddToRunResultZod>;

export const SendMessageResultZod = z.object({
    experimentId: IdentifierZod,
    sessionId: IdentifierZod,
    userMessage: ChatMessageZod,
    assistantMessage: ChatMessageZod,
});
export type SendMessageResult = z.infer<typeof SendMessageResultZod>;
