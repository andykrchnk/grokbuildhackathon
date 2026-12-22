import { useEffect, useState } from 'react';

import { completeDraft } from '../api/agent.ts';

import { ghostRest, noGhost, wantsCompletion } from './completion.ts';

/** A pause this long reads as "thinking about how to go on". */
const PAUSE = 450;

/**
 * The likely rest of the draft, asked for in a typing pause with the whole design as
 * context. Typing on drops the request; typing the offered characters keeps the offer.
 * It belongs to one draft at one moment, so it lives here rather than in Query.
 */
export function useCompletion({ designId, value, enabled, canAsk }: { designId?: string; value: string; enabled: boolean; canAsk: () => boolean }) {

    const [ghost, setGhost] = useState(noGhost);

    const completion = enabled ? ghostRest(ghost, value) : '';

    // An answer for this very draft, even an empty or dismissed one, is not asked for again.
    const wanted = enabled && !completion && ghost.draft !== value && wantsCompletion(value);

    useEffect(() => {

        if (!wanted || !designId) return;

        const controller = new AbortController();

        const timer = setTimeout(() => {

            if (!canAsk()) return;

            completeDraft({ designId, draft: value }, controller.signal)
                .then((text) => {

                    if (!controller.signal.aborted) setGhost({ draft: value, completion: text });
                })
                // Typing on is all that is lost.
                .catch(() => {});
        }, PAUSE);

        return () => {

            clearTimeout(timer);
            controller.abort();
        };
    }, [wanted, designId, value, canAsk]);

    return { completion, dismiss: () => setGhost({ draft: value, completion: '' }) };
}
