// Starts the API and the web app on this computer, with local data only: `pnpm demo` to try
// TendonAI without a sign-in, `pnpm dev:local` for development. See README.md.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

const demo = process.argv.includes('--demo');

function giveUp(message) {
    console.error('\n' + message + '\n');
    process.exit(1);
}

function isOlder(version, wanted) {
    const parts = version.split('.').map((part) => parseInt(part, 10) || 0);
    const index = wanted.findIndex((part, i) => (parts[i] ?? 0) !== part);

    return index >= 0 && (parts[index] ?? 0) < wanted[index];
}

/** Says what is missing before anything starts, because the errors of the programs themselves do not. */
function checkTools() {
    if (isOlder(process.versions.node, [24]))
        giveUp('TendonAI needs Node 24 or newer, and this is Node ' + process.versions.node + '. Get it from https://nodejs.org, then start again.');

    const { stdout, error } = spawnSync('bun', ['--version'], { encoding: 'utf8' });
    const version = stdout?.trim();

    if (error || !version) giveUp('TendonAI needs Bun, which was not found. Install it, open a new terminal and start again:\n\n  curl -fsSL https://bun.sh/install | bash');

    if (isOlder(version, [1, 2, 20])) giveUp('TendonAI needs Bun 1.2.20 or newer, and this is Bun ' + version + '. Update it, then start again:\n\n  bun upgrade');

    if (!existsSync(root + 'apps/web/node_modules/vite') || !existsSync(root + 'apps/server/node_modules/hono'))
        giveUp('The packages of TendonAI are not installed yet. Install them, then start again:\n\n  pnpm install');
}

checkTools();

function isFree(port, host) {
    return new Promise((resolve) => {
        const probe = createServer();

        probe.once('error', (error) => resolve(error.code === 'EADDRNOTAVAIL'));
        probe.listen(port, host, () => probe.close(() => resolve(true)));
    });
}

// Vite may listen on ::1 and the API on 127.0.0.1, so a port must be free on both.
async function freePort(first, setting) {
    if (!Number.isInteger(first) || first < 1 || first > 65_000) giveUp(setting + ' must be a port number, such as 5175.');

    for (let port = first; port < first + 50; port++) {
        if (!(await isFree(port, '127.0.0.1')) || !(await isFree(port, '::1'))) continue;

        if (port !== first) console.log('Port ' + first + ' is in use, so TendonAI takes ' + port + '.');

        return port;
    }

    return giveUp('The ports from ' + first + ' to ' + (first + 49) + ' are all in use. Set ' + setting + ' to another number, then start again.');
}

const apiPort = await freePort(Number(process.env.LOCAL_API_PORT || 3005), 'LOCAL_API_PORT');
const webPort = await freePort(Number(process.env.LOCAL_WEB_PORT || 5175), 'LOCAL_WEB_PORT');

// The working directories hold no .env file, so Bun does not load the shared settings.
const children = [
    // Whoever tries the demo changes no code, so nothing has to watch it.
    spawn('bun', demo ? ['src/local.ts', '--demo'] : ['--watch', 'src/local.ts'], { cwd: root + 'apps/server', stdio: 'inherit', env: { ...process.env, PORT: String(apiPort) } }),
    spawn('pnpm', ['exec', 'vite', '--port', String(webPort), '--strictPort'], {
        cwd: root + 'apps/web',
        stdio: 'inherit',
        env: { ...process.env, API_PROXY_TARGET: 'http://127.0.0.1:' + apiPort },
    }),
];

let stopping = false;
let ready = false;

async function answers(url) {
    while (!stopping) {
        const isReady = await fetch(url).then(
            (response) => response.ok,
            () => false,
        );

        if (isReady) return;
        await delay(200);
    }
}

// The address is the last thing in the terminal, and it works as soon as it is there.
void Promise.all([answers(`http://127.0.0.1:${apiPort}/health`), answers(`http://localhost:${webPort}/`)]).then(() => {
    if (stopping) return;

    ready = true;
    console.log(`\n${demo ? 'TendonAI is ready' : 'TendonAI for local development'}: http://localhost:${webPort}\n`);
});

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
    child.once('exit', (code) => {
        // Vite allows one development server per checkout, and says so with a stack trace.
        if (child === children[1] && !ready && !stopping)
            console.error('\nThe web app did not start. If TendonAI already runs from this folder, use that one, or stop it there and start again.\n');

        stop(code ?? 0);
    });
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => stop(0));
