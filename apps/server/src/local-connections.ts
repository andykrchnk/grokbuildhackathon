import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { ConnectionRecordZod, type ConnectionStore } from './connection-store.ts';

function read(file: string): Record<string, unknown> {

    if (!existsSync(file)) return {};

    // The file holds keys, so it stays private even when it was copied or restored.
    chmodSync(file, 0o600);

    try {

        const content: unknown = JSON.parse(readFileSync(file, 'utf8'));

        return content && typeof content === 'object' ? { ...content } : {};
    } catch {

        console.warn('Could not read ' + file + '. Connect your AI provider again.');

        return {};
    }
}

/** Keeps the providers chosen on this computer in one file that only its user can read. */
export function openConnectionFile(file: string): ConnectionStore {

    let records = new Map(Object.entries(read(file)));

    /** Memory follows the file, so what could not be written does not count either. */
    function commit(next: typeof records) {

        const draft = file + '.tmp';

        mkdirSync(dirname(file), { recursive: true });

        // A draft that a crash left behind would keep its own permissions.
        rmSync(draft, { force: true });
        writeFileSync(draft, JSON.stringify(Object.fromEntries(next), null, 2) + '\n', { mode: 0o600, flag: 'wx' });
        renameSync(draft, file);
        records = next;
    }

    return {
        load: async (owner) => ConnectionRecordZod.safeParse(records.get(owner)).data,
        async save(owner, record) {

            commit(new Map(records).set(owner, record));
        },
        async remove(owner) {

            const next = new Map(records);

            if (next.delete(owner)) commit(next);
        },
    };
}
