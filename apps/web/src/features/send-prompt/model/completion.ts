// The rules of inline completion, apart from the hook that asks for it.

/** A continuation of `draft`, as the server answered it. */
export interface Ghost {
    draft: string;
    completion: string;
}

export const noGhost: Ghost = { draft: '', completion: '' };

const MIN_DRAFT = 3;

/** The server reads at most this much of a draft. */
const MAX_DRAFT = 2000;

/** Whether a draft says enough to be worth finishing. */
export function wantsCompletion(draft: string) {

    return draft.trim().length >= MIN_DRAFT && draft.length <= MAX_DRAFT;
}

/** What is left of the ghost for the text in the field: typing its own characters uses it up, anything else drops it. */
export function ghostRest({ draft, completion }: Ghost, value: string) {

    if (!completion || !value.startsWith(draft)) return '';

    const full = draft + completion;

    return full.startsWith(value) ? full.slice(value.length) : '';
}
