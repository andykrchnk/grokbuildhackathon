import type { Suggestion } from '@repo/types';

// Replies from before suggestions existed end with "Next prompt: …". The line was meant for
// the composer, so it still does not show as part of the reply.
const marker = /\n?[ \t]*(?:[*_]{1,2})?next prompt(?:[*_]{1,2})?\s*:\s*(?:[*_]{1,2})?\s*(.*?)\s*(?:[*_]{1,2})?\s*$/i;

/** The reply without a trailing follow-up line. */
export function withoutNextPrompt(text: string) {

    const match = marker.exec(text);

    return match ? text.slice(0, match.index).trimEnd() : text;
}

/** What a project without a model offers: things to build, because there is nothing to change yet. */
export const starters: readonly Suggestion[] = [
    { kind: 'extend', title: 'Windshield wiper', prompt: 'Design a four-bar windshield wiper with a motor' },
    { kind: 'extend', title: 'Four-wheel rover', prompt: 'Build a small four-wheel rover with a sensor mast' },
    { kind: 'extend', title: 'Desk crane', prompt: 'Design a desk crane with a hand winch, a rope and a hook' },
    { kind: 'extend', title: 'Scissor lift', prompt: 'Build a scissor lift that raises a 2 kg tray' },
];
