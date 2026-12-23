import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, test } from 'bun:test';

import { createCleanUp, type CleanUpOptions } from './clean-up.ts';
import { createMemoryStore } from './connection-store.ts';
import { startServer } from './http.ts';
import { createMemoryDb } from './memory-db.ts';

const root = await mkdtemp(join(tmpdir(), 'clean-up-'));

afterAll(() => rm(root, { recursive: true, force: true }));

describe('clean-up', () => {

    test('sign-ins on the disk are tidied also where the accounts belong to another server', async () => {

        const done: string[] = [];

        const cleanUp = (mayErase: boolean) =>
            createCleanUp({
                connections: { tidy: async () => void done.push('tidy') },
                eraser: { resume: async () => void done.push('resume') },
                mayErase,
                store: { root },
                db: createMemoryDb().db,
            } as CleanUpOptions)();

        await cleanUp(false);
        expect(done).toEqual(['tidy']);
        await cleanUp(true);
        expect(done).toEqual(['tidy', 'tidy', 'resume']);
    });

    test('a server where people only have passwords tidies too', async () => {

        const tidied = Promise.withResolvers<void>();

        const server = await startServer({
            env: { ALLOWED_USERS: 'ana:' + (await Bun.password.hash('correct horse battery')), SESSION_SECRET: 's'.repeat(40) },
            db: createMemoryDb().db,
            closeDb: async () => undefined,
            root,
            hostname: '127.0.0.1',
            port: 0,
            connections: {
                place: 'server',
                store: createMemoryStore(),
                grok: {
                    find: async () => ({ problem: { code: 'cli_missing', title: 'Not here', detail: '', steps: [] } }),
                    forget: async () => {},
                    tidy: async () => tidied.resolve(),
                },
            },
        });

        try {

            await tidied.promise;
        } finally {

            await server.stop(true);
        }
    });
});
