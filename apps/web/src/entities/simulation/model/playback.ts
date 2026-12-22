import { create } from 'zustand';

import type { SimulationResult } from '@repo/types';

import { trackLive, type LiveFrame, type LivePose } from './followed.ts';

export const speeds = [0.25, 0.5, 1, 2];
interface PlaybackState {
    live: LivePose | null;
    time: number;
    playing: boolean;
    speed: number;
    duration: number;
    result: SimulationResult | null;
}
export const useSimulation = create<PlaybackState>(() => ({ live: null, time: 0, playing: false, speed: 1, duration: 0, result: null }));

const update = useSimulation.setState;

export const playback = {
    live: (frame: LiveFrame | null) => update(({ live }) => ({ live: frame && trackLive(live, frame) })),
    reset: () => update({ time: 0, playing: false }),
    toggle: () => update(({ playing, time, duration }) => ({ playing: duration > 0 && !playing, time: time >= duration ? 0 : time })),
    inspect: (time: number) => update(({ duration }) => ({ playing: false, time: Math.min(duration, Math.max(0, time)) })),
    seek: (time: number) => update(({ duration }) => ({ time: Math.min(duration, Math.max(0, time)) })),
    advance: (delta: number) =>
        update((state) => {

            const { time, speed, playing, duration } = state;

            if (!playing) return state;

            const next = Math.min(duration, time + delta * speed);

            return { time: next, playing: next < duration };
        }),
    changeSpeed: (speed: number) => update({ speed }),
    load: (result: SimulationResult | null) => update({ result, duration: result ? result.config.steps * result.config.timeStep : 0, time: 0, playing: false }),
};
