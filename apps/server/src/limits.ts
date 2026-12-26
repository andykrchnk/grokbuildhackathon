import { totalmem } from 'node:os';

import { DEMO_LIMITS } from '@repo/types';

// How much of this server the accounts that anybody can create with Google or GitHub may take. Everybody
// shares one container and one volume, so one stranger must not be able to fill them.

/** Home folders of command line tools that hold something, of all accounts and tools together. One of Grok Build takes up to about 15 MB of the volume with everybody's projects, as long as no home gets a copy of the CLI. The others hold little more than a sign-in between two runs. */
export const MAX_TOOL_FOLDERS = 40;

/** After this long without use, such a folder of an account is emptied. Its owner only has to sign in again. */
export const TOOL_FOLDER_IDLE_MS = 14 * 24 * 60 * 60_000;

/** Sign-ins to a command line tool that wait for somebody in the browser, of all users together. Each one is a running program for up to ten minutes. */
export const MAX_SIGN_INS = 5;

/** Checks of a connection per minute and account. They reach the provider from the address of this server, which must not become a tester for stolen keys. */
export const CHECKS_PER_MINUTE = 5;

/** Bytes of memory that this server may use. A container can have less than the computer it runs on. */
const MEMORY = Math.min(process.constrainedMemory() || Infinity, totalmem());

/** Whether there is no room for two command line tools of accounts beside everything else. Each run of one takes about 450 MB, Claude Code a little less. */
const isSmall = (memory: number) => memory < 3e9;

/** How many of the waiting sign-ins may be for Claude Code with this much memory. Its program takes about 126 MB until its user brings the code, and a small server needs that for the runs. */
export const maxClaudeSignIns = (memory: number) => (isSmall(memory) ? 2 : MAX_SIGN_INS);

export const MAX_CLAUDE_SIGN_INS = maxClaudeSignIns(MEMORY);

/** Runs of the design agent at once, of everybody, with this much memory. Each one keeps a compiler busy. */
export const maxRuns = (memory: number) => (isSmall(memory) ? 2 : 3);

export const MAX_RUNS = maxRuns(MEMORY);

/**
 * Command line tools that work on designs at once: one for each run, one for each specialist of a team until the team
 * ends or another one of it needs the place, and at the beginning of a run one each for the planner and the sketch
 * beside the designer. What the server itself and the waiting sign-ins take stays free. The runs always fit. On a small
 * server a specialist works in the place of another run, while the planner and the sketch leave those places free.
 */
export const maxTools = (memory: number) => Math.max(maxRuns(memory), Math.floor((memory - 1e9 - maxClaudeSignIns(memory) * 126e6) / 450e6));

export const MAX_TOOLS = maxTools(MEMORY);

export interface Shares {
    /** How many the team may have at once, where that is limited. */
    team?: number;
    /** How many one account may have at once. */
    each: number;
    /** How many all accounts together may have at once. What is left stays free for the admins. */
    accounts?: number;
}

/** What may go on at the same time with this much memory. */
export function placesWith(memory: number) {

    const small = isSmall(memory);

    return {
        /** What is left of all runs stays free for the team. */
        run: { each: 1, accounts: maxRuns(memory) - 1 },
        // Not all of them are calculated at once, but whoever waits for that holds a whole model in memory.
        simulation: { each: 1, accounts: small ? 2 : 8 },
        export: { each: 1, accounts: small ? 1 : 2 },
        stress: { each: 1, accounts: small ? 2 : 4 },
        /** Runs a command line tool, where the account uses one. */
        enhance: { team: 2, each: 1, accounts: small ? 1 : 4 },
        suggest: { each: 1 },
        complete: { team: 6, each: 1, accounts: 12 },
        talk: { team: 6, each: 1, accounts: 12 },
        /** Requests that read a whole model. A detailed one takes up to 100 MB and, for a tenth of a second or more, the thread that answers everybody. */
        model: { team: small ? 3 : undefined, each: 1, accounts: small ? 1 : 2 },
        /** Requests of any kind, except for streams. */
        request: { each: 12 },
        /** Open pages that follow what happens to a design. */
        stream: { each: 8 },
        /** Creating, deleting and restoring projects, one after the other: their number is checked, and a new one erases what was deleted. */
        create: { each: 1 },
    } satisfies Record<string, Shares>;
}

export const PLACES = placesWith(MEMORY);

/** How long a request waits for its place before it is refused. The one before it is often about to end. */
export const PLACE_PATIENCE_MS = 15_000;

/** Requests of an account that may wait for places of one kind. A few tabs that open together send about as many. */
export const MAX_WAITING = 100;

/** Runs an account may start within 24 hours. */
export const RUNS_PER_DAY = 30;

/** Requests of an account per minute. */
export const REQUESTS_PER_MINUTE = 300;

/** Projects of an account. Removed ones do not count. */
export const MAX_DESIGNS = DEMO_LIMITS.projects;

/** Bytes that everything an account has stored may take, removed projects included. */
export const MAX_STORED_BYTES = DEMO_LIMITS.megabytes * 1024 * 1024;

/** Bytes that have to stay free on a volume of this size for accounts to start something new. The rest is for the work that goes on and for the team. */
export const minFreeBytes = (volume: number) => Math.min(1024 * 1024 * 1024, volume * 0.15);

/** After this long, a design that an account removed is erased for good. A new project erases it at once. */
export const KEEP_REMOVED_MS = 24 * 60 * 60_000;

/** How often the server clears away what nobody needs any more. */
export const CLEAN_UP_EVERY_MS = 6 * 60 * 60_000;
