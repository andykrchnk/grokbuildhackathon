/** Counts events per key for a while. */
export function createTally(windowMs: number) {

    const events = new Map<string, number[]>();

    const recent = (key: string) => (events.get(key) ?? []).filter((time) => Date.now() - time < windowMs);

    function set(key: string, times: number[]) {

        if (times.length) events.set(key, times);
        else events.delete(key);
    }

    // Forget what is over so the map cannot grow without bound.
    setInterval(() => {

        for (const key of events.keys()) set(key, recent(key));
    }, 60_000).unref();

    return {
        count: (key: string) => recent(key).length,
        add: (key: string) => set(key, [...recent(key), Date.now()]),
        /** Takes back the last one. */
        undo: (key: string) => set(key, recent(key).slice(0, -1)),
        clear: (key: string) => void events.delete(key),
    };
}
