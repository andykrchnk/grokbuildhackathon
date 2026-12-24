import { $$experiment, type Workspace } from '@repo/harness';

// What the user wrote and nobody has searched for new targets yet. It lies beside the design, so a target survives a run that
// was stopped, a planner that could not be asked and a restart of the server. Every message leaves once the planner has read it.

/** After this many unusable answers about it a message is given up, so that it cannot block the design for good. */
const MAX_TRIES = 2;

/** Only a planner that fails for long lets more of them wait. */
const MAX_WAITING = 20;

export function createUnread(target: Workspace) {

    // Changes of the file wait for each other.
    let queue: Promise<unknown> = Promise.resolve();

    function change(next: (messages: Awaited<ReturnType<typeof $$experiment.readUnread>>) => typeof messages) {

        const result = queue.then(async () => $$experiment.writeUnread(target, next(await $$experiment.readUnread(target))));

        queue = result.catch(() => {});

        return result;
    }

    return {
        add: (text: string) => change((messages) => [...messages, { text, tries: 0 }].slice(-MAX_WAITING)),
        /** The messages that wait, oldest first. */
        async list() {

            await queue;

            return (await $$experiment.readUnread(target)).map(({ text }) => text);
        },
        /** The planner has read the oldest `count` messages. */
        done: (count: number) => change((messages) => messages.slice(count)),
        /** The planner gave no usable answer about the oldest `count` messages. */
        failed: (count: number) =>
            change((messages) => messages.flatMap(({ text, tries }, index) => (index >= count ? { text, tries } : tries + 1 < MAX_TRIES ? { text, tries: tries + 1 } : []))),
        /** Takes back the newest message, because the user was asked to send it again. */
        drop: (text: string) => change((messages) => (messages.at(-1)?.text === text ? messages.slice(0, -1) : messages)),
        /** Resolves when nothing is being written any more. */
        settled: () => queue,
    };
}
