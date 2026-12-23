import { execFileSync } from 'node:child_process';

/**
 * Proves at startup that the CAD compiler runs as a user of its own, away from what the server knows.
 * True when that holds, so that the server can take designs of people nobody knows; undefined where the
 * compiler does not run as a child process of a server started as root.
 */
export function checkCadIsolation(env: Readonly<Record<string, string | undefined>>): boolean | undefined {

    const uid = env.CAD_UID;

    if (env.CAD_RUNTIME !== 'process' || !uid || process.getuid?.() !== 0) return undefined;

    try {

        const probe = "let r='readable';try{require('fs').readFileSync('/proc/1/environ')}catch{r='protected'}console.log(process.getuid()+' '+r)";

        const [user, environment] = execFileSync('setpriv', ['--reuid=' + uid, '--regid=' + (env.CAD_GID ?? uid), '--clear-groups', '--no-new-privs', 'node', '-e', probe], {
            encoding: 'utf8',
            timeout: 10000,
            env: { PATH: env.PATH },
        })
            .trim()
            .split(' ');

        console.log(`CAD compiler runs as uid ${user}; server environment ${environment}.`);

        return user === uid && environment === 'protected';
    } catch {

        console.error('CAD compiler user switch failed; designs will not build.');

        return false;
    }
}
