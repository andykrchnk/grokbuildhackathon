import { z } from 'zod';

import { IdentifierZod } from './common.ts';

// A named design: the project shown on the home screen and in the switcher. It links to
// a harness experiment once engineering inputs exist; a name alone is valid.

/** Longest design name, in characters after trimming. */
export const DESIGN_NAME_MAX = 80;

export const DesignNameZod = z.string().trim().min(1, 'Name the design.').max(DESIGN_NAME_MAX, `Use at most ${DESIGN_NAME_MAX} characters.`);

export const DesignRecordZod = z.object({
    id: IdentifierZod,
    name: DesignNameZod,
    experimentId: IdentifierZod.optional(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
});
export type DesignRecord = z.infer<typeof DesignRecordZod>;

export const DesignCreateInputZod = z.object({ name: DesignNameZod.optional() });
export type DesignCreateInput = z.input<typeof DesignCreateInputZod>;

export const DesignIdInputZod = z.object({ designId: IdentifierZod });
export type DesignIdInput = z.infer<typeof DesignIdInputZod>;

// Chat messages are stored one document per message, ordered by a server key.
// Only safe references to tool calls are kept: no raw arguments or results.

/** Longest prompt accepted, in characters. */
export const CHAT_MESSAGE_MAX = 8000;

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
});
export type SendMessageInput = z.infer<typeof SendMessageInputZod>;

export const SendMessageResultZod = z.object({
    experimentId: IdentifierZod,
    sessionId: IdentifierZod,
    userMessage: ChatMessageZod,
    assistantMessage: ChatMessageZod,
});
export type SendMessageResult = z.infer<typeof SendMessageResultZod>;
