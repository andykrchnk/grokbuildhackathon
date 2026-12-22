import { z } from 'zod';

import type { ExperimentEvent } from './events.ts';

// The log of one agent run: every status line, stage, tool call and note, in the
// order it happened. The server stores it with the reply and the web applies the
// same rules to live events, so both always show the same history.

/** Most entries one run keeps; the oldest thoughts go first. */
export const ACTIVITY_MAX = 400;

// Long enough for a note between agents; every other line stays far below it.
const TEXT_MAX = 800;

export const ActivityEntryZod = z.object({
    id: z.string().min(1).max(200),
    /** When it started. */
    at: z.iso.datetime(),
    /** What the agent thinks about, a stage of the run, a tool call or a note to other agents. */
    kind: z.enum(['thought', 'stage', 'tool', 'note']),
    text: z.string().max(TEXT_MAX),
    /** What came out of it, in one line. */
    detail: z.string().max(TEXT_MAX).optional(),
    /** The specialist that did it; absent for the lead agent. */
    actor: z.string().max(60).optional(),
    /** Who a note is for; absent when it is for the whole team. */
    to: z.string().max(60).optional(),
    tool: z.string().max(100).optional(),
    status: z.enum(['active', 'complete', 'error']).optional(),
    endedAt: z.iso.datetime().optional(),
});
export type ActivityEntry = z.infer<typeof ActivityEntryZod>;

const clip = (text: string) => (text.length > TEXT_MAX ? text.slice(0, TEXT_MAX - 1) + '…' : text);

// The log goes to a database that would store an undefined field as null.
const by = (actor: string | undefined) => (actor ? { actor } : {});

function append(entries: readonly ActivityEntry[], entry: ActivityEntry): ActivityEntry[] {

    const next = [...entries, entry];

    if (next.length <= ACTIVITY_MAX) return next;

    const oldest = next.findIndex((item) => item.kind === 'thought');

    next.splice(Math.max(0, oldest), 1);

    return next;
}

/** Applies one run event to the log. Returns the same array when the event is not part of it. */
export function recordActivity(entries: readonly ActivityEntry[], event: ExperimentEvent): readonly ActivityEntry[] {

    switch (event.type) {
        case 'agent.progress': {

            const kind = event.kind ?? 'stage';

            const text = clip(event.message.trim());

            if (kind === 'status' || !text || entries.some((entry) => entry.id === event.eventId)) return entries;

            // A retried request thinks the same titles again.
            const last = entries.findLast((entry) => entry.actor === event.actor);

            if (last?.kind === kind && last.text === text) return entries;

            return append(entries, { id: event.eventId, at: event.timestamp, kind, text, ...by(event.actor), ...(event.to ? { to: event.to } : {}) });
        }

        case 'agent.tool.started': {

            if (entries.some((entry) => entry.id === event.callId)) return entries;

            return append(entries, {
                id: event.callId,
                at: event.timestamp,
                kind: 'tool',
                tool: event.tool.slice(0, 100),
                text: clip(event.label ?? event.tool),
                status: 'active',
                ...by(event.actor),
            });
        }

        case 'agent.tool.completed': {

            const status = event.success ? 'complete' : 'error';

            const detail = event.detail === undefined ? {} : { detail: clip(event.detail) };

            if (!entries.some((entry) => entry.id === event.callId))
                return append(entries, {
                    id: event.callId,
                    at: event.timestamp,
                    kind: 'tool',
                    tool: event.tool.slice(0, 100),
                    text: clip(event.tool),
                    status,
                    endedAt: event.timestamp,
                    ...by(event.actor),
                    ...detail,
                });

            return entries.map((entry) => (entry.id === event.callId ? { ...entry, status, endedAt: event.timestamp, ...detail } : entry));
        }

        case 'agent.failed':
        case 'agent.cancelled':
        case 'agent.completed': {

            // Nothing stays spinning after the run ended.
            const closed = entries.some((entry) => entry.status === 'active')
                ? entries.map((entry) =>
                      entry.status === 'active'
                          ? { ...entry, status: event.type === 'agent.completed' ? ('complete' as const) : ('error' as const), endedAt: event.timestamp }
                          : entry,
                  )
                : entries;

            if (event.type === 'agent.completed') return closed;

            const text = event.type === 'agent.failed' ? clip(event.reason) : 'Stopped';

            return append(closed, { id: event.eventId, at: event.timestamp, kind: 'stage', text, status: 'error' });
        }

        default:
            return entries;
    }
}
