// How much of this server the accounts that anybody can create with Google or GitHub may take. Everybody
// shares one container and one volume, so one stranger must not be able to fill them.

/** Grok folders that hold something, of all accounts together. Each one keeps an unpacked CLI of hundreds of megabytes on the volume with everybody's projects. */
export const MAX_GROK_FOLDERS = 40;

/** After this long without use, the Grok folder of an account is emptied. Its owner only has to sign in again. */
export const GROK_FOLDER_IDLE_MS = 14 * 24 * 60 * 60_000;

/** Grok sign-ins that wait for somebody in the browser, of all users together. Each one is a running program for up to five minutes. */
export const MAX_GROK_SIGN_INS = 5;

/** Checks of a connection per minute and account. They reach the provider from the address of this server, which must not become a tester for stolen keys. */
export const CHECKS_PER_MINUTE = 5;

/** Runs of the design agent at once, of everybody. Each one keeps a compiler busy. */
export const MAX_RUNS = 3;

interface Shares {
    /** How many the team may have at once, where that is limited. */
    team?: number;
    /** How many one account may have at once. */
    each: number;
    /** How many all accounts together may have at once. What is left stays free for the admins. */
    accounts?: number;
}

/** What may go on at the same time. */
export const PLACES = {
    run: { each: 1, accounts: MAX_RUNS - 1 },
    simulation: { each: 1, accounts: 8 },
    export: { each: 1, accounts: 2 },
    stress: { each: 1, accounts: 4 },
    enhance: { team: 2, each: 1, accounts: 4 },
    suggest: { each: 1 },
    complete: { team: 6, each: 1, accounts: 12 },
    talk: { team: 6, each: 1, accounts: 12 },
    /** Open pages that follow what happens to a design. */
    stream: { each: 8 },
    /** New projects, one after the other, so that their number can be checked. */
    create: { each: 1 },
} satisfies Record<string, Shares>;

/** How long a simulation, a stress test or a download waits for its place before it is refused. The one before it is often about to end. */
export const PLACE_PATIENCE_MS = 15_000;

/** Runs an account may start within 24 hours. */
export const RUNS_PER_DAY = 30;

/** Requests of an account per minute. */
export const REQUESTS_PER_MINUTE = 300;

/** Projects of an account. Removed ones do not count. */
export const MAX_DESIGNS = 20;

/** Bytes that everything an account has stored may take. */
export const MAX_STORED_BYTES = 200 * 1024 * 1024;

/** Bytes that have to stay free on the volume for accounts to start something new. The rest is for the work that goes on and for the team. */
export const MIN_FREE_BYTES = 1024 * 1024 * 1024;

/** After this long, a design that an account removed is erased for good. */
export const KEEP_REMOVED_MS = 14 * 24 * 60 * 60_000;

/** How often the server clears away what nobody needs any more. */
export const CLEAN_UP_EVERY_MS = 6 * 60 * 60_000;
