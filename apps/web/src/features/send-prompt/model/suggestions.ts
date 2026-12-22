import type { Suggestion } from '@repo/types';

import type { ChatTurn } from './turns.ts';

// Which next steps the composer offers, and what choosing one does to the draft.

export const MAX_SUGGESTIONS = 4;

/** The reply whose directions apply now: the last turn, once its run ended. */
export function settledReply(turns: readonly ChatTurn[]) {

    const last = turns.at(-1);

    if (last?.role !== 'assistant' || !last.status || last.status === 'pending' || last.status === 'streaming') return undefined;

    return last;
}

/** Stored directions win; asked ones fill in when the reply has none. Two that say the same count once. */
export function chooseSuggestions(stored: readonly Suggestion[] | undefined, asked: readonly Suggestion[] | undefined) {

    const source = stored?.length ? stored : (asked ?? []);

    const unique = new Map<string, Suggestion>();

    for (const item of source) if (!unique.has(item.prompt)) unique.set(item.prompt, item);

    return [...unique.values()].slice(0, MAX_SUGGESTIONS);
}

/** Puts a direction into the draft: it replaces an empty draft or another direction, and follows the user's own words. */
export function draftWith(draft: string, prompt: string, offered: readonly Suggestion[]) {

    const own = draft.trim();

    if (!own || own === prompt || offered.some((item) => item.prompt === own)) return prompt;

    return draft.trimEnd() + '\n' + prompt;
}
