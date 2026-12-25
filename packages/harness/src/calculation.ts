import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { totalmem } from 'node:os';
import { fileURLToPath } from 'node:url';

import { createSlots } from '@repo/cad';
import { DesignFormatError, NotImplementedError } from '@repo/types';

import type { LastLine, Line } from './worker.ts';

/** There is no place for more work of a kind right now. */
export class BusyError extends DesignFormatError {}

/** What one worker does, how much of the server it may take and what a person reads when it does not work out. */
export interface CalculationKind {
    worker: URL;
    /** Milliseconds one calculation may take. The time when the computer sleeps does not count. */
    timeLimit: number;
    /** Megabytes for its JavaScript objects. Buffers and the physics engine come on top. */
    heap: number;
    /** How many of the team, and how many others, may wait for their turn. */
    maxWaiting: number;
    busy: string;
    tooSlow: string;
    outOfMemory: string;
}

export interface CalculationOptions<Piece> {
    signal?: AbortSignal;
    /** Work of the team goes first. */
    isTeam?: boolean;
    /** Gets what the worker sends before it is done. */
    onPiece?: (piece: Piece) => void;
}

/** Milliseconds somebody waits for a turn. */
const PATIENCE = 120_000;

/** Enough for the longest replay with the longest part IDs, sent once in pieces and once as the answer. */
const MOST_OUTPUT = 96 * 1024 * 1024;

const MOST_LOG = 10_000;

/** In how many steps the time limit of a calculation is counted. */
const STEPS = 60;

/** Bytes of memory that everything on this server shares. */
function memoryOfServer() {

    // The limit of the container. It is asked here too, because Bun may only know the whole computer. Without a limit the file is missing or says "max".
    const limits = ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes'].map((file) => {

        try {

            return Number(readFileSync(file, 'utf8'));
        } catch {

            return NaN;
        }
    });

    return Math.min(...[process.constrainedMemory(), totalmem(), ...limits].filter((bytes) => bytes > 0));
}

/** How many calculations fit beside the server. A stress test takes up to 750 MB and a simulation up to 370 MB, each for a few seconds. */
export function capacityOf(memory: number) {

    return {
        /** Of one kind at once. */
        places: memory > 6e9 ? 2 : 1,
        /** On a small server the kinds take turns with each other as well. */
        shared:
            memory < 2e9
                ? createSlots({
                      places: 1,
                      maxWaiting: 8,
                      maxWait: PATIENCE,
                      busy: () => new BusyError('Other simulations and stress tests are still running. Try again in a moment.'),
                  })
                : undefined,
    };
}

const server = capacityOf(memoryOfServer());

// When the container runs out of memory, Linux should stop the calculation and not the server.
const EXPENDABLE = ['-c', '{ echo 1000 > /proc/self/oom_score_adj; } 2>/dev/null; exec "$@"', 'sh'];

function start({ worker, heap }: CalculationKind) {

    // The server runs in Bun, which has no limit for the memory of a program.
    const node = process.execPath.endsWith('node') ? process.execPath : 'node';

    const command = [node, '--disable-warning=ExperimentalWarning', '--max-heap-size=' + heap, fileURLToPath(worker)];

    const [file, ...args] = process.platform === 'linux' ? ['sh', ...EXPENDABLE, ...command] : command;

    // It needs none of the server's settings, let alone its keys.
    return spawn(file, args, { env: { PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin' } });
}

/** A library may print something of its own in between, which is no message. */
function parse(line: string) {

    try {

        const message: unknown = JSON.parse(line);

        return message && typeof message === 'object' ? (message as Line) : undefined;
    } catch {

        return undefined;
    }
}

/** One calculation from start to end. */
async function run<Piece>(kind: CalculationKind, problem: unknown, { signal, onPiece }: CalculationOptions<Piece>): Promise<unknown> {

    signal?.throwIfAborted();

    const child = start(kind);

    const { promise: ended, resolve, reject } = Promise.withResolvers<NodeJS.Signals | null>();

    let last: LastLine | undefined, stopped: 'time' | 'size' | undefined;

    const stop = (reason?: typeof stopped) => {

        stopped ??= reason;
        child.kill('SIGKILL');
    };

    const cancel = () => stop();

    let size = 0,
        log = '',
        line: string[] = [];

    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {

        size += chunk.length;

        if (size > MOST_OUTPUT) return stop('size');

        const [rest, ...starts] = chunk.split('\n');

        line.push(rest);

        for (const next of starts) {

            const message = parse(line.join(''));

            line = [next];

            if (!message) continue;

            if ('piece' in message) onPiece?.(message.piece as Piece);
            else last = message;
        }
    });

    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {

        log = (log + chunk).slice(-MOST_LOG);
    });

    // A process that ends early closes its input. How it ended says what happened.
    child.stdin.on('error', () => undefined);
    child.stdin.end(JSON.stringify(problem));
    // Passed on as it is, a missing program would look like a missing design.
    child.on('error', ({ message }) => reject(new Error('The calculation could not start: ' + message)));
    child.on('close', (_, killedBy) => resolve(killedBy));

    // One timer for the whole limit goes by the clock. A laptop that slept would stop the calculation as soon as
    // it wakes up, although it had no time to work. Of many short steps, sleep only delays the one it falls into.
    let left = STEPS;

    const timer = setInterval(() => {

        if (--left === 0) stop('time');
    }, kind.timeLimit / STEPS);

    signal?.addEventListener('abort', cancel, { once: true });

    try {

        const killedBy = await ended;

        signal?.throwIfAborted();

        if (last) return read(last, log);

        if (stopped === 'time') throw new DesignFormatError(kind.tooSlow);

        if (killedBy && !stopped) throw new DesignFormatError(kind.outOfMemory);
    } finally {

        clearInterval(timer);
        signal?.removeEventListener('abort', cancel);
    }

    throw new Error('The calculation ' + (stopped ? 'printed too much.' : 'ended without an answer: ' + log.trim().slice(-500)));
}

/** The answer, or the error that the worker met as if it had happened here. */
function read(last: LastLine, log: string) {

    if ('answer' in last) return last.answer;

    if ('refusal' in last) throw new DesignFormatError(last.refusal);

    if ('missing' in last) throw Object.assign(new NotImplementedError('This'), { message: last.missing });

    throw new Error(last.failure, { cause: log });
}

/**
 * Prepares calculations that run in a process of their own. They cannot hold up the server, they can be
 * stopped at any moment, and all of their memory is free again as soon as they end.
 */
export function createCalculation<Problem, Answer, Piece = never>(kind: CalculationKind, { places, shared } = server) {

    const turns = createSlots({ places, maxWaiting: kind.maxWaiting, maxWait: PATIENCE, busy: () => new BusyError(kind.busy) });

    return async (problem: Problem, options: CalculationOptions<Piece> = {}): Promise<Answer> => {

        const { signal, isTeam } = options;

        const turn = await turns.wait(signal, isTeam);

        try {

            const place = await shared?.wait(signal, isTeam);

            try {

                return (await run(kind, problem, options)) as Answer;
            } finally {

                if (place !== undefined) shared?.release(place);
            }
        } finally {

            turns.release(turn);
        }
    };
}
