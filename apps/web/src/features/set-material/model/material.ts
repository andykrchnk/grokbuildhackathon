import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { useAssembly, useMaterialTrial } from '@/entities/assembly';
import { changeMaterial, type Material, type MaterialChange } from '@repo/types';

import { setMaterial } from '../api/material.ts';

import { mergeChanges } from './changes.ts';

interface Unsaved {
    /** The material as the user wants it, saved or not. */
    wanted: Material | null;
    waiting: MaterialChange | null;
    saving: boolean;
    timer: number | undefined;
}

/**
 * Edits the material of one part. Every change shows on the part at once and is saved in
 * the background, one request at a time. Mount it anew for another part.
 */
export function useMaterialEditor(experimentId: string | undefined, partId: string, saved: Material | undefined) {

    const client = useQueryClient();

    const trial = useMaterialTrial((state) => (state.partId === partId ? state.material : null));

    // The trial also shows what the pointer rests on; this is only what was chosen.
    const [chosen, setChosen] = useState<Material | null>(null);

    const [failed, setFailed] = useState<{ message: string; change: MaterialChange } | null>(null);

    const state = useRef<Unsaved>({ wanted: null, waiting: null, saving: false, timer: undefined }).current;

    const base = useRef(saved);

    base.current = saved;

    const settle = useCallback(() => {

        const { show, clear, partId: shown } = useMaterialTrial.getState();

        if (state.wanted) show(partId, state.wanted);
        else if (shown === partId) clear();
    }, [partId, state]);

    const save = useCallback(async () => {

        window.clearTimeout(state.timer);

        if (state.saving || !state.waiting || !experimentId) return;

        state.saving = true;

        for (let change: MaterialChange | null = state.waiting; change; change = state.waiting) {

            state.waiting = null;

            const before = useAssembly.getState().latest;

            try {

                const model = await setMaterial({ experimentId, partId, ...change });

                if (!model) continue;
                client.setQueryData(['preview', experimentId], model);

                // Another design may have been opened meanwhile.
                if (useAssembly.getState().latest === before) useAssembly.getState().display(model);
            } catch (error) {

                // The part returns to what is really saved.
                setFailed({ message: error instanceof Error ? error.message : 'Could not save the change.', change: mergeChanges(change, state.waiting ?? {}) });
                state.waiting = null;
            }
        }

        state.saving = false;
        state.wanted = null;
        setChosen(null);
        settle();
    }, [client, experimentId, partId, settle, state]);

    /** Shows a change without saving it. */
    const preview = useCallback(
        (change: MaterialChange) => {

            const from = state.wanted ?? base.current;

            if (from) useMaterialTrial.getState().show(partId, changeMaterial(from, change));
        },
        [partId, state],
    );

    /** Shows and saves a change, after `delay` milliseconds without another one. */
    const apply = useCallback(
        (change: MaterialChange, delay = 0) => {

            const from = state.wanted ?? base.current;

            if (!from) return;
            setFailed(null);
            state.wanted = changeMaterial(from, change);
            setChosen(state.wanted);
            state.waiting = mergeChanges(state.waiting, change);
            settle();
            window.clearTimeout(state.timer);
            state.timer = window.setTimeout(() => void save(), delay);
        },
        [save, settle, state],
    );

    // Leaving the part saves what still waits. Nothing tried but not chosen stays behind.
    useEffect(
        () => () => {

            void save();
            settle();
        },
        [save, settle],
    );

    return { shown: trial ?? saved, chosen: chosen ?? saved, preview, cancel: settle, apply, failed, retry: () => failed && apply(failed.change) };
}
