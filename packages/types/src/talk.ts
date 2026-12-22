import { z } from 'zod';

import { IdentifierZod } from './common.ts';

// Talking to the team by voice. One spokesperson answers for all agents: the browser sends
// what it heard as text and reads the answer aloud. Nothing of it is stored; a change the
// user asks for goes to the agents as an ordinary message.

/** Most turns of the spoken conversation that travel with a request. */
export const SPOKEN_TURNS_MAX = 12;

export const SpokenTurnZod = z.object({ from: z.enum(['user', 'team']), text: z.string().trim().min(1).max(2000) });
export type SpokenTurn = z.infer<typeof SpokenTurnZod>;

export const TalkInputZod = z
    .object({
        designId: IdentifierZod,
        /** What the user said, as the browser's speech recognition wrote it down. */
        said: z.string().trim().min(1).max(2000).optional(),
        /** Something the team should speak up about without being asked. */
        event: z.enum(['progress', 'finished']).optional(),
        /** Language tag the browser listens and speaks in, such as "sk-SK". */
        language: z
            .string()
            .max(20)
            .regex(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/),
        turns: z.array(SpokenTurnZod).max(SPOKEN_TURNS_MAX).default([]),
    })
    .refine(({ said, event }) => (said === undefined) !== (event === undefined), 'Send either what the user said or an event.');
export type TalkInput = z.input<typeof TalkInputZod>;

export const TalkReplyZod = z.object({
    /** The words to read aloud; empty when there is nothing new to say. */
    say: z.string().max(1200),
    /** `send` passes `request` to the agents, `stop` ends the running work, `leave` ends the talk. */
    action: z.enum(['answer', 'send', 'stop', 'leave']),
    request: z.string().max(2000).optional(),
    /** Parts and agents named in `say`, in order, with the exact words used for them. */
    mentions: z.array(z.object({ text: z.string().min(1).max(120), kind: z.enum(['part', 'agent']), name: z.string().min(1).max(120) })).max(12),
});
export type TalkReply = z.infer<typeof TalkReplyZod>;
