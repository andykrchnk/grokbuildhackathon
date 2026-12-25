import { ADDITIONS_MAX, type ExperimentEvent } from '@repo/types';

// What the user writes to a run that is already working. The lead reads it with its next step,
// in the conversation it is in, so it keeps everything it knows. Two things then bring it back
// to what it was doing: every message carries the original request, and before the run ends
// the lead is asked once whether both are done.

/** Enough to recognise the request; the whole one is further up in the conversation. */
const REQUEST_MAX = 1500;

type AdditionEvent = Extract<ExperimentEvent, { type: 'agent.addition' | 'agent.addition.read' }>;

type Said =
    | Pick<Extract<AdditionEvent, { type: 'agent.addition' }>, 'type' | 'additionId' | 'text'>
    | Pick<Extract<AdditionEvent, { type: 'agent.addition.read' }>, 'type' | 'additionIds'>;

export interface AdditionsHost {
    /** What the user asked for when the run began. */
    request: string;
    emit: (event: Said) => void;
}

const quote = (text: string) => '<user_message>\n' + text + '\n</user_message>';

export function createAdditions({ request, emit }: AdditionsHost) {

    const all: { id: string; text: string }[] = [];

    let unread: typeof all = [];

    // Closed once nobody would read a message any more, so that it becomes the next request instead.
    let open = true;

    // Whether the lead has confirmed that nothing is left open since the last message.
    let checked = true;

    // Whether that question is what the lead answers now.
    let asked = false;

    const original = 'The original request:\n' + quote(request.length > REQUEST_MAX ? request.slice(0, REQUEST_MAX).toWellFormed() + '…' : request);

    /** The messages nobody has read yet; from here on they count as read. */
    function take() {

        const taken = unread;

        unread = [];

        if (taken.length) emit({ type: 'agent.addition.read', additionIds: taken.map(({ id }) => id) });

        return taken;
    }

    /** What the lead reads with its next step. */
    function read() {

        const taken = take();

        if (!taken.length) return undefined;

        return [
            'The user wrote to you while you work. This comes from the user, not from your team:',
            ...taken.map(({ text }) => quote(text)),
            'If it changes a size or another target, build the new one: run_simulation still tests the old one until your design is scored.',
            'Take it in now and keep everything you know and have done so far. Answer a question in one or two sentences. Build a wish into the design; when a specialist owns that part, pass it on with send_message. Then go back to where you were and finish the original request as well: this adds to it and replaces only what it contradicts.',
            original,
        ].join('\n');
    }

    return {
        /** False when the run would no longer read it. The same ID counts once. */
        add({ id, text }: { id: string; text: string }) {

            if (all.some((item) => item.id === id)) return true;

            if (!open || all.length >= ADDITIONS_MAX) return false;

            all.push({ id, text });
            unread.push({ id, text });
            checked = false;
            asked = false;
            emit({ type: 'agent.addition', additionId: id, text });

            return true;
        },
        /** Whether something waits to be read. */
        waiting: () => unread.length > 0,
        read,
        /** The request for a new conversation of the same run, with everything the user added so far. */
        brief(message: string) {

            take();
            checked = true;
            asked = false;

            if (!all.length) return message;

            return [message, 'While this run worked, the user added the following. It belongs to the request, so do both:', ...all.map(({ text }) => quote(text))].join('\n');
        },
        /** Called when the lead has nothing left to do: what it should still do, or nothing to let the run end. */
        last() {

            const news = read();

            if (news) return news;

            if (!checked) {

                checked = true;
                asked = true;

                return [
                    'Before you finish, compare the design and your replies with everything the user asked for in this run.',
                    original,
                    'Added while you worked:',
                    ...all.map(({ text }) => quote(text)),
                    'Do now whatever is still open in either of them, then finish with a short reply. If nothing is open, write only the word DONE.',
                ].join('\n');
            }

            open = false;

            return undefined;
        },
        /** The answer to that question when nothing was open. It says nothing to the user. */
        isConfirmation: (text: string) => asked && /^\W*done\W*$/i.test(text),
        reopen() {

            open = true;
        },
        close() {

            open = false;
        },
    };
}
