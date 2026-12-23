// The server starts this at start-up exactly as it starts a CAD build, but without Node's own rules.
// It prints which system user it is and whether the system lets it read the settings of the server and
// open a socket. See isolationProblems in src/compiler-process.ts.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';

function readSettings(server) {
    try {
        readFileSync('/proc/' + server + '/environ');
        return 'readable';
    } catch {
        return 'refused';
    }
}

const socket = await new Promise((resolve) => {
    const server = createServer();
    server.on('error', ({ code }) => resolve(code));
    server.listen(0, '127.0.0.1', () => server.close(() => resolve('open')));
});

console.log(process.getuid(), readSettings(process.argv[2]), socket);
