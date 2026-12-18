import { create } from 'zustand';

export const duration = 10;
export const iterations = [
    { label: 'Iteration 01', name: 'Solid gears', summary: 'Both gears have solid webs.' },
    { label: 'Iteration 02', name: 'Lightened wheel', summary: 'Eight holes reduce the mass of the driven gear. The pinion is still solid.' },
    { label: 'Iteration 03', name: 'Lightened gear pair', summary: 'The pinion now has six holes. The driven gear keeps its eight.' },
];
export const speeds = [0.25, 0.5, 1, 2];
export const useSimulation = create(() => ({ time: 0, playing: false, speed: 1, iteration: 2 }));

const update = useSimulation.setState;

export const playback = {
    reset: () => update({ time: 0, playing: false }),
    toggle: () => update(({ playing, time }) => ({ playing: !playing, time: time >= duration ? 0 : time })),
    seek: (time: number) => update({ time: Math.min(duration, Math.max(0, time)) }),
    advance: (delta: number) =>
        update((state) => {

            const { time, speed, playing } = state;

            if (!playing) return state;

            const next = Math.min(duration, time + delta * speed);

            return { time: next, playing: next < duration };
        }),
    changeSpeed: (speed: number) => update({ speed }),
    load: (iteration: number) => update({ iteration, time: 0, playing: false }),
};
