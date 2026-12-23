import { readFileSync } from 'node:fs';

// Linux counts here how often it stopped a program of this container because the memory was full.
const EVENTS = '/sys/fs/cgroup/memory.events';

/** The number in the text of that file. */
function readKills(events: string) {

    return Number(/^oom_kill (\d+)$/m.exec(events)?.[1] ?? 0);
}

/** How many programs were stopped for that reason so far. Always 0 where nobody counts them, as on somebody's own computer. */
function kills() {

    if (process.platform !== 'linux') return 0;

    try {

        return readKills(readFileSync(EVENTS, 'utf8'));
    } catch {

        return 0;
    }
}

export const $$memory = { readKills, kills } as const;
