import { z } from 'zod';

import type { ExperimentEvent } from './events.ts';

// What the user writes to a run that is already working. The agent reads it with its next
// step and goes on with the same conversation, so it belongs to the reply it came into,
// not to a run of its own.

/** Longest text of one message to the agent, in characters. */
export const CHAT_MESSAGE_MAX = 8000;

/** How many one run takes; later ones wait for its end. */
export const ADDITIONS_MAX = 20;

export const AdditionZod = z.object({
    id: z.string().min(1).max(128),
    /** When the user sent it. */
    at: z.iso.datetime(),
    text: z.string().min(1).max(CHAT_MESSAGE_MAX),
    /** Length of the reply when the agent read it, which is its place in the text. Absent while it is unread. */
    after: z.int().nonnegative().optional(),
});
export type Addition = z.infer<typeof AdditionZod>;

/** Applies one run event. `length` is how long the reply is by now. Returns the same array when the event does not concern it. */
export function recordAddition(additions: readonly Addition[], event: ExperimentEvent, length: number): readonly Addition[] {

    if (event.type === 'agent.addition') {

        const { additionId: id, text, timestamp: at } = event;

        const known = additions.findIndex((item) => item.id === id);

        return known < 0 ? [...additions, { id, at, text }] : additions.map((item, index) => (index === known ? { ...item, at, text } : item));
    }

    if (event.type === 'agent.addition.read') {

        const { additionIds } = event;

        const unread = ({ id, after }: Addition) => after === undefined && additionIds.includes(id);

        return additions.some(unread) ? additions.map((item) => (unread(item) ? { ...item, after: length } : item)) : additions;
    }

    return additions;
}
