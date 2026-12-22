// `pnpm dev:local`: the API and the web app for development on this computer, with local
// data only. See "Local development" in README.md.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

function isFree(port, host) {
    return new Promise((resolve) => {
        const probe = createServer();

        probe.once('error', (error) => resolve(error.code === 'EADDRNOTAVAIL'));
        probe.listen(port, host, () => probe.close(() => resolve(true)));
    });
}

// Vite may listen on ::1 and the API on 127.0.0.1, so a port must be free on both.
async function freePort(first) {
    for (let port = first; port < first + 50; port++) {
        if ((await isFree(port, '127.0.0.1')) && (await isFree(port, '::1'))) return port;
    }

    throw new Error('No free port from ' + first);
}

const apiPort = await freePort(Number(process.env.LOCAL_API_PORT) || 3005);
const webPort = await freePort(Number(process.env.LOCAL_WEB_PORT) || 5175);

// The working directories hold no .env file, so Bun does not load the shared settings.
const children = [
    spawn('bun', ['--watch', 'src/local.ts'], { cwd: root + 'apps/server', stdio: 'inherit', env: { ...process.env, PORT: String(apiPort) } }),
    spawn('pnpm', ['exec', 'vite', '--port', String(webPort), '--strictPort'], {
        cwd: root + 'apps/web',
        stdio: 'inherit',
        env: { ...process.env, API_PROXY_TARGET: 'http://127.0.0.1:' + apiPort },
    }),
];

console.log(`\nTendonAI for local development: http://localhost:${webPort}\n`);

let stopping = false;

function stop(code) {
    if (stopping) return;

    stopping = true;
    process.exitCode = code;

    for (const child of children) child.kill('SIGTERM');

    // Open event streams can keep a server from closing; nothing is lost by ending it.
    setTimeout(() => {
        for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, 2000).unref();
}

for (const child of children) {
    child.once('error', (error) => {
        console.error('Could not start ' + child.spawnfile + ': ' + error.message);
        stop(1);
    });
    child.once('exit', (code) => stop(code ?? 0));
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => stop(0));
