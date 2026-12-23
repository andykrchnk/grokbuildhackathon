import { z } from 'zod';

import { TalkReplyZod, type TalkInput } from '@repo/types';
import { apiFetch } from '@/shared/api/http';
import { sentenceOf } from '@/shared/api/refusal';

/** A problem worded for the user. */
export class VoiceError extends Error {
    override name = 'VoiceError';
}

const messages: Partial<Record<number, string>> = {
    401: 'Your session ended. Sign in again to talk.',
    408: 'The answer took too long. Try again.',
    429: 'The team is talking to others. Try again in a moment.',
    501: 'This AI provider cannot talk. Connect one with an API key to use voice.',
};

/** What the team's spokesperson says to what was heard, or about how the run is going. */
export async function talk(input: TalkInput, signal: AbortSignal) {

    const response = await apiFetch('/trpc/agent.talk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
        signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]),
    }).catch((error: unknown) => {

        if (signal.aborted) throw error;
        throw new VoiceError('Could not reach the team. Check your connection and try again.');
    });

    if (!response.ok)
        throw new VoiceError((response.status === 429 ? await sentenceOf(response) : undefined) ?? messages[response.status] ?? 'The team could not answer. Try again.');

    return z.object({ result: z.object({ data: TalkReplyZod }) }).parse(await response.json()).result.data;
}
