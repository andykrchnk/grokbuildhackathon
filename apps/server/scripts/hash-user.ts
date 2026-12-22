// Prints one ALLOWED_USERS entry: `username:<argon2 hash>`. The password is read
// without echo and never written anywhere. With --generate it is made here and shown once.
import { execFileSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { createInterface } from 'node:readline';

import { usernameOf } from '../src/auth.ts';

// An email stands for the part before the @, as it does for older entries.
const username = usernameOf(process.argv[2] ?? '');

if (!username) {

    console.error('Usage: pnpm --filter @repo/server user:hash ana [--generate] [--railway]\nA username has 1 to 40 letters, digits, dots, dashes, underscores or plus signs.');
    process.exit(1);
}

function ask(question: string) {

    return new Promise<string>((resolve) => {

        const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });

        process.stdout.write(question);

        const write = process.stdout.write.bind(process.stdout);

        // Mute echo while the password is typed.
        (process.stdout as { write: typeof write }).write = () => true;
        rl.question('', (answer) => {

            process.stdout.write = write;
            process.stdout.write('\n');
            rl.close();
            resolve(answer);
        });
    });
}

const MIN_LENGTH = 8;

// Without characters that look alike, such as 0 and O or 1 and l.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';

function generatePassword() {

    return Array.from({ length: 16 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
}

async function askPassword() {

    const typed = await ask('Password for ' + username + ' (min. ' + MIN_LENGTH + ' characters, empty to generate one): ');

    if (!typed) return { password: generatePassword(), generated: true };

    if (typed.length < MIN_LENGTH) {

        console.error('Password must be at least ' + MIN_LENGTH + ' characters.');
        process.exit(1);
    }

    if ((await ask('Repeat password: ')) !== typed) {

        console.error('Passwords do not match.');
        process.exit(1);
    }

    return { password: typed, generated: false };
}

const { password, generated } = process.argv.includes('--generate') ? { password: generatePassword(), generated: true } : await askPassword();

const entry = username + ':' + (await Bun.password.hash(password));

function showGenerated() {

    if (generated) console.log('\nPassword for ' + username + ': ' + password + '\nSave it now, it is not shown again.');
}

if (!process.argv.includes('--railway')) {

    console.log('\nAdd this entry to ALLOWED_USERS (separate several with ;):\n');
    console.log(entry);
    showGenerated();
    process.exit(0);
}

// Adds the account to the linked Railway service, replacing an older entry for the same user.
const current =
    execFileSync('railway', ['variables', '--kv'], { encoding: 'utf8' })
        .split('\n')
        .find((line) => line.startsWith('ALLOWED_USERS='))
        ?.slice('ALLOWED_USERS='.length) ?? '';

const entries = current
    .split(';')
    .map((item) => item.trim())
    .filter((item) => item && usernameOf(item.split(':')[0] ?? '') !== username);

execFileSync('railway', ['variables', '--set', 'ALLOWED_USERS=' + [...entries, entry].join(';')], { stdio: ['ignore', 'ignore', 'inherit'] });
console.log('\n' + username + ' can sign in once Railway finishes redeploying (about a minute).');
showGenerated();
