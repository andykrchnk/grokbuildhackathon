import { expect, test } from 'bun:test';

import { timeLimit } from './time-limit.ts';

// The Dockerfile runs this with the Bun of the server, because one version forgets a limit that is used twice.

const aborted = (signal: AbortSignal) => Promise.race([new Promise((done) => signal.addEventListener('abort', () => done(signal.reason), { once: true })), Bun.sleep(2000)]);

function stopListening(signal: AbortSignal) {

    const listener = () => {};

    signal.addEventListener('abort', listener);
    signal.removeEventListener('abort', listener);
}

test('a time limit still comes after somebody stopped listening to it', async () => {

    const signal = timeLimit(50);

    stopListening(signal);
    expect(await aborted(signal)).toMatchObject({ name: 'TimeoutError' });
});

test('a time limit ends together with the others, whichever comes first', async () => {

    const controller = new AbortController();

    const signal = timeLimit(60_000, undefined, controller.signal);

    stopListening(signal);
    controller.abort(new Error('Stopped by the user'));
    expect(signal.reason).toMatchObject({ message: 'Stopped by the user' });

    const late = timeLimit(50, new AbortController().signal);

    stopListening(late);
    expect(await aborted(late)).toMatchObject({ name: 'TimeoutError' });
});
