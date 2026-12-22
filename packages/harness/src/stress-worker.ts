import { text } from 'node:stream/consumers';

import { $$stress, type StressProblem } from '@repo/physics';
import { DesignFormatError } from '@repo/types';

// Runs as a process of its own: a problem comes in, an answer or the reason why there is none goes out.
function answer(problem: StressProblem) {

    try {

        return { answer: $$stress.test(problem) };
    } catch (error) {

        // Only what the person can change is told in words. The rest ends in the server's log.
        if (error instanceof DesignFormatError) return { refusal: error.message };
        throw error;
    }
}

process.stdout.write(JSON.stringify(answer(JSON.parse(await text(process.stdin)) as StressProblem)));
