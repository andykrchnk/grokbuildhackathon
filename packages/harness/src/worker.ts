import { text } from 'node:stream/consumers';

import { DesignFormatError, NotImplementedError } from '@repo/types';

// Every calculation starts a process that loads this file, so it imports next to nothing.

/** How a worker ends: with its answer, or with the reason why there is none. */
export type LastLine = { answer: unknown } | { refusal: string } | { missing: string } | { failure: string };

/** One line that a worker prints. Pieces come while it still works. */
export type Line = { piece: unknown } | LastLine;

/** The worker's side of a calculation: reads the problem and prints pieces while it works, then the answer. */
export async function answer<Problem, Piece = never>(solve: (problem: Problem, send: (piece: Piece) => Promise<void>) => unknown) {

    // Resolves when the line is out. A calculation that never pauses would keep all of them until its end.
    const print = (line: Line) => new Promise<void>((resolve) => void process.stdout.write(JSON.stringify(line) + '\n', () => resolve()));

    try {

        await print({ answer: await solve(JSON.parse(await text(process.stdin)) as Problem, (piece) => print({ piece })) });
    } catch (error) {

        if (!(error instanceof Error)) throw error;

        if (error instanceof DesignFormatError) await print({ refusal: error.message });
        else if (error instanceof NotImplementedError) await print({ missing: error.message });
        else {

            // Where it happened is for the log of the server.
            console.error(error);
            await print({ failure: error.message });
        }
    }
}
