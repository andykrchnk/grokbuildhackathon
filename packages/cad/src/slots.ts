export interface SlotsOptions {
    /** How many may work at once. */
    places: number;
    /** How many of the team, and how many others, may wait for a place; the next one is turned away. */
    maxWaiting: number;
    /** Milliseconds before a waiting one gives up. */
    maxWait: number;
    /** What somebody hears who finds no place. */
    busy: () => Error;
}

/** Numbered places for heavy work such as the CAD compilers. The team waits in a queue of its own, which goes before everybody else. */
export function createSlots({ places, maxWaiting, maxWait, busy }: SlotsOptions) {

    const free = Array.from({ length: places }, (_, slot) => slot);

    type Queue = ((slot: number) => void)[];

    const team: Queue = [],
        others: Queue = [];

    /** A place that is free right now. */
    const take = () => free.shift();

    function release(slot: number) {

        // Hand it straight to the oldest waiting build, so that a warmup can't take it in between.
        const next = team.shift() ?? others.shift();

        if (next) next(slot);
        else free.push(slot);
    }

    /** Resolves once a place belongs to the caller, who has to release it. */
    async function wait(signal?: AbortSignal, isTeam = false): Promise<number> {

        signal?.throwIfAborted();

        const slot = take();

        if (slot !== undefined) return slot;

        const queue = isTeam ? team : others;

        if (queue.length >= maxWaiting) throw busy();

        const { promise, resolve, reject } = Promise.withResolvers<number>();

        function leave(reason: unknown) {

            const place = queue.indexOf(resolve);

            if (place >= 0) queue.splice(place, 1);
            reject(reason);
        }

        const cancel = () => leave(signal?.reason);

        const timer = setTimeout(() => leave(busy()), maxWait);

        queue.push(resolve);
        signal?.addEventListener('abort', cancel, { once: true });

        try {

            return await promise;
        } finally {

            clearTimeout(timer);
            signal?.removeEventListener('abort', cancel);
        }
    }

    return { take, wait, release };
}
