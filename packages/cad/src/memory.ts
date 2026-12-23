import { readFileSync } from 'node:fs';
import { totalmem } from 'node:os';

// Where Linux keeps the limit of a container. It is asked here too, because Bun may only know the whole computer.
const LIMITS = ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes'];

/** Bytes of memory that everything on this server shares. */
export function memoryOfServer(files = LIMITS) {

    // Without a limit the file is missing or says "max".
    const limits = files.map((file) => {

        try {

            return Number(readFileSync(file, 'utf8'));
        } catch {

            return NaN;
        }
    });

    return Math.min(...[process.constrainedMemory(), totalmem(), ...limits].filter((bytes) => bytes > 0));
}
