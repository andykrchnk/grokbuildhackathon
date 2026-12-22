import { useQuery } from '@tanstack/react-query';
import { create } from 'zustand';

import { suggestNext } from '../api/agent.ts';

import { useConversation } from './conversation.ts';
import { chooseSuggestions, settledReply } from './suggestions.ts';

// Kept under the app's existing `axial.*` prefix like the other saved settings.
const key = 'axial.agent.suggestions';

function read() {

    try {

        return localStorage.getItem(key) !== 'hidden';
    } catch {

        return true;
    }
}

/** Whether next steps show above the composer. */
export const useSuggestionsShown = create<{ shown: boolean }>(() => ({ shown: typeof localStorage === 'undefined' || read() }));

export function showSuggestions(shown: boolean) {

    useSuggestionsShown.setState({ shown });

    try {

        if (shown) localStorage.removeItem(key);
        else localStorage.setItem(key, 'hidden');
    } catch {

        // Private mode or a full quota: the choice still applies for this visit.
    }
}

/**
 * Where the design could go after its latest reply: stored with the reply, or asked for
 * once while nothing runs. The reply's id is the key, so one ended run asks one time.
 */
export function useSuggestions({ enabled }: { enabled: boolean }) {

    const designId = useConversation((state) => state.designId);

    const reply = useConversation((state) => (state.phase === 'submitted' || state.phase === 'streaming' ? undefined : settledReply(state.turns)));

    const shown = useSuggestionsShown((state) => state.shown);

    const wanted = Boolean(enabled && shown && designId && reply && !reply.suggestions?.length);

    const query = useQuery({
        queryKey: ['suggestions', designId, reply?.id],
        queryFn: ({ signal }) => suggestNext(designId ?? '', signal),
        enabled: wanted,
        staleTime: Infinity,
        retry: false,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
    });

    return {
        shown,
        items: enabled && reply ? chooseSuggestions(reply.suggestions, query.data) : [],
        loading: wanted && query.isFetching,
    };
}
