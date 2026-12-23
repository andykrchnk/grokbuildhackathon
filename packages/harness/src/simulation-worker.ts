import { $$world, type WorldConfig } from '@repo/physics';
import type { SimulationFrame } from '@repo/types';

import { answer } from './worker.ts';

export interface SimulationProblem extends Omit<WorldConfig, 'runtime'> {
    /** Somebody watches, so frames go out while the others are still computed. */
    isLive: boolean;
}

// Runs as a process of its own: a design and its surroundings come in, their motion goes out.
await answer<SimulationProblem, SimulationFrame>(async ({ isLive, ...config }, send) => {

    const world = $$world.create({ ...config, runtime: await $$world.initialize() });

    return $$world.stream(world, async (frame) => {

        if (isLive) await send(frame);
    });
});
