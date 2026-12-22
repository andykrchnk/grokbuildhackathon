import { useEffect, useState } from 'react';

import { useAssembly, useMaterialTrial } from '@/entities/assembly';
import { useSimulation } from '@/entities/simulation';
import { useStress, useStressHover } from '@/entities/stress';
import { useSpotlight } from '@/entities/team';
import { useCameraCommand, useCameraSensitivity } from '@/features/control-camera';
import { useConversation } from '@/features/send-prompt';

/** Longer than any glide in the scene, so nothing freezes halfway. */
const TAIL = 2500;

const stores = [useAssembly, useMaterialTrial, useSimulation, useSpotlight, useCameraCommand, useCameraSensitivity, useConversation, useStress, useStressHover];

const inputs = ['pointermove', 'pointerdown', 'pointerup', 'wheel', 'keydown', 'keyup', 'touchmove', 'resize', 'focus'] as const;

/**
 * Whether the scene has to draw every frame. It does while an agent works, a simulation plays
 * or a stress test runs or swings, and for a moment after any input or change. Otherwise the
 * canvas rests and only draws when React changes something in it.
 */
export function useAwake() {

    const [awake, setAwake] = useState(true);

    const busy = useConversation((state) => state.phase === 'submitted' || state.phase === 'streaming');

    const playing = useSimulation((state) => state.playing || Boolean(state.live));

    // A new answer grows in within the moment that every change of the test keeps the scene awake.
    const testing = useStress((state) => state.isOpen && (state.isSwinging || state.isRunning));

    useEffect(() => {

        let last = performance.now();

        let timer: number | undefined;

        const check = () => {

            const left = last + TAIL - performance.now();

            timer = left > 0 ? window.setTimeout(check, left) : undefined;

            if (left <= 0) setAwake(false);
        };

        const wake = () => {

            last = performance.now();

            if (timer !== undefined) return;
            setAwake(true);
            timer = window.setTimeout(check, TAIL);
        };

        const options = { capture: true, passive: true };

        timer = window.setTimeout(check, TAIL);

        for (const input of inputs) window.addEventListener(input, wake, options);

        const leave = stores.map((store) => store.subscribe(wake));

        return () => {

            window.clearTimeout(timer);

            for (const input of inputs) window.removeEventListener(input, wake, options);

            for (const stop of leave) stop();
        };
    }, []);

    return awake || busy || playing || testing;
}
