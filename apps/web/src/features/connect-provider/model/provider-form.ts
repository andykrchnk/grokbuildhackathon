import { useEffect, useReducer, useRef, useState } from 'react';

import type { ConnectionStatus, ProviderOption } from '@repo/types';

import { checkConnection, saveConnection } from '../api/connection';

import { describeFailure, useStatusRefresh } from './connection';
import { canResume, doubtKey, formReducer, hasStoredKey, readForm, startForm } from './form';

interface ProviderFormOptions {
    option: ProviderOption;
    status: ConnectionStatus;
    /** Connects it for agents of a team, so the provider in use stays. */
    team?: boolean;
    onConnected: () => void;
}

/**
 * Runs the form of one provider. Plain requests instead of mutations: a mutation would keep
 * the key in its cache.
 */
export function useProviderForm({ option, status, team, onConnected }: ProviderFormOptions) {

    const [state, dispatch] = useReducer(formReducer, undefined, () => startForm(option.id, status));

    /** The key the user was asked about because it looks like one of another provider. */
    const [asked, setAsked] = useState('');

    const refresh = useStatusRefresh();

    const stored = hasStoredKey(status, option.id);

    const mounted = useRef(true);

    useEffect(() => {

        mounted.current = true;

        return () => {

            mounted.current = false;
        };
    }, []);

    const busy = state.stage === 'checking' || state.stage === 'saving' || state.stage === 'done';

    const doubt = state.apiKey && asked === state.apiKey ? doubtKey(state.apiKey, option, status.options) : undefined;

    async function submit() {

        if (busy) return;

        const entry = readForm(state, { option, stored, team });

        if ('field' in entry) return dispatch({ type: 'invalid', field: entry.field, message: entry.message });

        const saving = state.stage === 'checked';

        if (!saving && !doubt && doubtKey(state.apiKey, option, status.options)) return setAsked(state.apiKey);

        const turn = state.turn + 1;

        dispatch({ type: saving ? 'save' : 'check' });

        try {

            const check = await (saving ? saveConnection : checkConnection)(entry.input);

            dispatch({ type: 'answer', turn, check });

            if (!saving || !check.ok) return;

            await refresh(entry.input);

            // Whoever went somewhere else in the meantime stays there.
            if (mounted.current) onConnected();
        } catch (error) {

            dispatch({ type: 'fail', turn, message: describeFailure(error) });
        }
    }

    // With a stored key or address there is nothing to enter first, and the check is free.
    const resume = useRef(canResume(status, option));

    useEffect(() => {

        if (!resume.current) return;
        resume.current = false;
        void submit();
        // Only once, when the form opens.
    }, []);

    return {
        state,
        busy,
        stored,
        /** Why the key may belong somewhere else; sending it needs a second press. */
        doubt,
        edit: (field: 'apiKey' | 'baseUrl', value: string) => dispatch({ type: 'edit', field, value }),
        pick: (value: string) => dispatch({ type: 'model', value }),
        submit,
    };
}
