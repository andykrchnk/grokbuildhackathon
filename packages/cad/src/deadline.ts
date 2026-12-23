import { DesignFormatError } from '@repo/types';

export type Check = () => void;

/** Nobody else is answered while this thread measures or draws, so both ask now and then whether their time is up. Throws once it is. */
export function createCheck(maxMs: number, message: string): Check {

    const end = performance.now() + maxMs;

    return () => {

        if (performance.now() >= end) throw new DesignFormatError(message);
    };
}
