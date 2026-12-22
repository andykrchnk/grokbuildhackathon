import { create } from 'zustand';

import type { SimulationResult } from '@repo/types';

import { advanceLive, trackLive, type LiveFrame, type LivePose, type Pose } from './followed.ts';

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

/** The pose on screen: the agent's running simulation, or the recording at its current time. */
export function currentPose({ live, result, time }: Pick<PlaybackState, 'live' | 'result' | 'time'> = useSimulation.getState()): Pose | undefined {

    if (live) return live.shown;

    if (!result) return undefined;

    const index = time / result.config.timeStep;

    const at = Math.floor(index);

    const from = result.frames[at]?.transforms;

    return from && { from, to: result.frames[Math.ceil(index)]?.transforms ?? from, fraction: index - at };
}

export const playback = {
    live: (frame: LiveFrame | null) => update(({ live }) => ({ live: frame && trackLive(live, frame) })),
    reset: () => update({ time: 0, playing: false }),
    toggle: () => update(({ playing, time, duration }) => ({ playing: duration > 0 && !playing, time: time >= duration ? 0 : time })),
    inspect: (time: number) => update(({ duration }) => ({ playing: false, time: Math.min(duration, Math.max(0, time)) })),
    seek: (time: number) => update(({ duration }) => ({ time: Math.min(duration, Math.max(0, time)) })),
    advance: (delta: number) =>
        update((state) => {

            const { live, time, speed, playing, duration } = state;

            if (live) {

                const next = advanceLive(live, delta);

                return next === live ? state : { live: next };
            }

            if (!playing) return state;

            const next = Math.min(duration, time + delta * speed);

            return { time: next, playing: next < duration };
        }),
    changeSpeed: (speed: number) => update({ speed }),
    load: (result: SimulationResult | null) => update({ result, duration: result ? result.config.steps * result.config.timeStep : 0, time: 0, playing: false }),
};
