import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { createMemoryDb, type Doc } from './memory-db.ts';

// The database of the local development mode: memory, mirrored into one JSON file. Small
// on purpose. It holds one developer's designs and chats, not production load.

const SAVE_AFTER_MS = 200;

function encode(collections: Record<string, Doc[]>) {

    // JSON.stringify turns a Date into a string before the replacer sees it, so look at the original.
    return JSON.stringify(
        collections,
        function (this: Record<string, unknown>, key, value: unknown) {

            const original = this[key];

            return original instanceof Date ? { $date: original.toISOString() } : value;
        },
        2,
    );
}

function decode(text: string) {

    return JSON.parse(text, (_key, value: unknown) =>
        typeof value === 'object' && value !== null && '$date' in value && Object.keys(value).length === 1 ? new Date(String(value.$date)) : value,
    ) as Record<string, Doc[]>;
}

/** Opens the file, or starts empty without one. `close` writes what is still waiting. */
export function openLocalDb(file: string) {

    let timer: ReturnType<typeof setTimeout> | undefined;

    const { db, collections } = createMemoryDb({
        initial: existsSync(file) ? decode(readFileSync(file, 'utf8')) : {},
        onChange() {

            timer ??= setTimeout(save, SAVE_AFTER_MS);
        },
    });

    function save() {

        clearTimeout(timer);
        timer = undefined;
        mkdirSync(dirname(file), { recursive: true });

        // A rename replaces the file in one step, so a crash leaves the old or the new one, never half.
        writeFileSync(file + '.tmp', encode(Object.fromEntries([...collections].map(([name, { docs }]) => [name, docs]))), { mode: 0o600 });
        renameSync(file + '.tmp', file);
    }

    return {
        db,
        async close() {

            if (timer) save();
        },
    };
}
