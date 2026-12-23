import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { createServer, type ViteDevServer } from 'vite';

import config from './vite.config.ts';

import type { AddressInfo } from 'node:net';

// A small copy of the repository, served with the real settings, so no real key is touched
// and a dev server that already runs here is left alone.

let repository = '';

let server: ViteDevServer;

let address = '';

const files = {
    'pnpm-workspace.yaml': '',
    'apps/web/src/main.ts': 'export {};',
    'packages/types/src/index.ts': 'export {};',
    'node_modules/three/three.js': 'export {};',
    'node_modules/three/server.key': 'secret',
    'apps/web/.env.local': 'secret',
    '.env': 'secret',
    '.local/account.json': '"secret"',
    '.local/demo/connections.json': '"secret"',
};

const ask = (path: string) => fetch(address + path, { headers: { Origin: 'http://localhost:9999' } });

before(async () => {

    repository = await realpath(await mkdtemp(join(tmpdir(), 'web-config-')));

    for (const [name, content] of Object.entries(files)) {

        await mkdir(join(repository, name, '..'), { recursive: true });
        await writeFile(join(repository, name), content);
    }

    server = await createServer({
        root: join(repository, 'apps/web'),
        configFile: false,
        logLevel: 'silent',
        appType: 'custom',
        optimizeDeps: { noDiscovery: true },
        server: { ...config.server, proxy: undefined, host: '127.0.0.1', port: 0, hmr: false, ws: false, watch: null },
    });

    await server.listen();
    address = 'http://127.0.0.1:' + (server.httpServer?.address() as AddressInfo).port;
});

after(async () => {

    await server?.close();
    await rm(repository, { recursive: true, force: true });
});

test('the dev server hands out the code of the app and nothing else of the repository', async () => {

    for (const name of Object.keys(files)) {

        const { status } = await ask('/@fs' + repository + '/' + name);

        assert.equal(status, /secret/.test(files[name as keyof typeof files]) || name === 'pnpm-workspace.yaml' ? 403 : 200, name);
    }
});

test('a page of another site on this computer cannot read an answer', async () => {

    const answer = await ask('/src/main.ts');

    assert.equal(answer.status, 200);
    assert.equal(answer.headers.get('access-control-allow-origin'), null);
});
