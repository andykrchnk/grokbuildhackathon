import { create } from 'zustand';

import { registerPrivateReset } from '@/shared/lib/private-state';
import { SPOKEN_TURNS_MAX, type SpokenTurn } from '@repo/types';

import { talk, VoiceError } from '../api/talk';

import { useVoiceLanguage } from './language';
import { followLevel } from './level';
import { listen, oneAtATime, openMicrophone, type Listener, type Microphone } from './listen';
import { speak, warmUpVoice } from './speak';
import { locateMentions, withoutEcho, type SpokenMention } from './words';

// A spoken conversation with the team. One spokesperson answers for all agents, knows the
// model and the live run, and hands changes over to the ordinary chat. The user can cut in at
// any time, by voice or with a click.

export type TalkPhase = 'off' | 'starting' | 'listening' | 'thinking' | 'speaking';

interface TalkState {
    phase: TalkPhase;
    muted: boolean;
    /** What the user is saying. */
    heard: string;
    /** The last answer; it stays until the user speaks again. */
    say: string;
    /** How far the answer was read, in characters. */
    at: number;
    mentions: readonly SpokenMention[];
    problem: string;
}

const initial: TalkState = { phase: 'off', muted: false, heard: '', say: '', at: 0, mentions: [], problem: '' };

export const useTalk = create<TalkState>(() => initial);

const update = useTalk.setState;

const get = useTalk.getState;

/** A pause this long after words that are certain ends the user's turn. */
const PAUSE = 1000;

/** Words the browser may still change get more time. */
const UNSETTLED = 1900;

export interface TalkHandlers {
    /** The user asked for a change; the text goes to the agents. */
    onRequest: (text: string) => void;
    /** The user wants the running work to stop. */
    onStop: () => void;
}

type Event = 'progress' | 'finished';

interface Session {
    designId: string;
    handlers: TalkHandlers;
    listener: Listener;
    microphone?: Microphone;
    unfollow?: () => void;
    turns: SpokenTurn[];
    /** Ends the user's turn. */
    timer?: ReturnType<typeof setTimeout>;
    /** The question on its way. */
    question?: { said?: string; event?: Event; controller: AbortController };
    hush?: () => void;
    /** What the microphone may hear from the loudspeaker. */
    echo: string;
    /** Answers cannot be heard, and the user knows. */
    silent?: boolean;
    /** A finished run nobody has heard about yet. */
    finished: boolean;
}

let session: Session | undefined;

function wait() {

    if (!session) return;
    update({ phase: 'listening', heard: '' });
    session.echo = '';
    session.question = undefined;

    if (!get().muted) session.listener.restart();

    if (session.finished) void ask({ event: 'finished' });
}

/** Cuts the answer short; what was not read yet is dropped. */
function hush() {

    session?.hush?.();

    if (session) session.hush = undefined;
}

function onText(raw: string, settled: boolean) {

    if (!session) return;

    const { phase, heard } = get();

    const text = withoutEcho(raw, session.echo);

    if (!text) return;

    // The browser reports the same words again when it is sure of them.
    if (phase === 'thinking' && text === session.question?.said) return;

    if (phase === 'speaking') hush();

    if (phase === 'thinking') {

        const { event, controller } = session.question ?? {};

        controller?.abort();
        session.question = undefined;

        if (event === 'finished') session.finished = true;
    }

    if (text !== heard || phase !== 'listening') update({ phase: 'listening', heard: text, problem: '' });
    clearTimeout(session.timer);
    session.timer = setTimeout(submit, settled ? PAUSE : UNSETTLED);
}

/** Sends what was heard so far. */
function submit() {

    const said = get().heard.trim();

    if (said) void ask({ said: said.slice(0, 2000) });
}

async function ask(input: { said: string } | { event: Event }) {

    const asking = session;

    if (!asking) return;

    clearTimeout(asking.timer);

    const controller = new AbortController();

    asking.question = { ...input, controller };

    if ('event' in input) asking.finished = false;

    update({ phase: 'thinking', problem: '' });

    try {

        const { language } = useVoiceLanguage.getState();

        const reply = await talk({ ...input, designId: asking.designId, language, turns: asking.turns.slice(-SPOKEN_TURNS_MAX) }, controller.signal);

        if (session !== asking || controller.signal.aborted) return;

        const said = 'said' in input ? [{ from: 'user' as const, text: input.said }] : [];

        asking.turns = [...asking.turns, ...said, ...(reply.say ? [{ from: 'team' as const, text: reply.say }] : [])];

        if (reply.action === 'send' && reply.request) asking.handlers.onRequest(reply.request);

        if (reply.action === 'stop') asking.handlers.onStop();

        if (!reply.say) return wait();

        update({ phase: 'speaking', heard: '', say: reply.say, at: 0, mentions: locateMentions(reply.say, reply.mentions) });
        asking.question = undefined;
        asking.echo = reply.say;

        // Keeps listening while it speaks, so the user can cut in. Phones cannot do both.
        if (oneAtATime()) asking.listener.pause();
        else if (!get().muted) asking.listener.restart();

        asking.hush = speak({
            text: reply.say,
            language,
            onProgress: (at) => update({ at }),
            onEnd: (silent) => {

                asking.hush = undefined;

                if (reply.action === 'leave') return endTalk();
                update({ at: reply.say.length, problem: silent && !asking.silent ? 'This browser has no working voice for this language, so answers are only shown.' : '' });
                asking.silent = silent;
                wait();
            },
        });
    } catch (error) {

        if (session !== asking || controller.signal.aborted) return;

        // Nobody asked for a report, so nobody has to hear that there is none.
        if ('said' in input) update({ problem: error instanceof VoiceError ? error.message : 'The team could not answer. Try again.' });
        wait();
    }
}

/** Starts talking about a design. Call it from a click: the browser may ask for the microphone. */
export async function startTalk({ designId, handlers }: { designId: string; handlers: TalkHandlers }) {

    endTalk();
    warmUpVoice();

    const starting: Session = {
        designId,
        handlers,
        turns: [],
        echo: '',
        finished: false,
        listener: listen({
            language: () => useVoiceLanguage.getState().language,
            onText,
            onProblem: (problem) => {

                endTalk();
                update({ problem });
            },
        }),
    };

    session = starting;
    update({ ...initial, phase: 'starting' });

    try {

        const microphone = await openMicrophone();

        if (session !== starting) return microphone?.close();
        starting.microphone = microphone;
        starting.unfollow = followLevel(() => (get().phase === 'speaking' || get().muted ? 0 : (microphone?.read() ?? 0)));
        wait();
    } catch (error) {

        if (session !== starting) return;
        endTalk();
        update({ problem: error instanceof Error ? error.message : 'The microphone could not be opened.' });
    }
}

export function endTalk() {

    if (session) {

        clearTimeout(session.timer);
        session.question?.controller.abort();
        session.listener.pause();
        session.hush?.();
        session.unfollow?.();
        session.microphone?.close();
    }

    session = undefined;
    update(initial);
}

export function dismissVoiceProblem() {

    update({ problem: '' });
}

/** The one big control: cuts the answer or the question short, or sends what was heard without waiting. */
export function pressTalk() {

    const { phase, muted, heard } = get();

    if (!session) return;

    if (muted) return muteTalk(false);

    if (phase === 'speaking') {

        hush();
        wait();
    } else if (phase === 'thinking') {

        session.question?.controller.abort();
        wait();
    } else if (phase === 'listening' && heard) submit();
}

export function muteTalk(muted: boolean) {

    if (!session) return;
    clearTimeout(session.timer);
    session.microphone?.mute(muted);
    update({ muted, heard: '' });

    if (muted) session.listener.pause();
    else if (get().phase === 'listening' || !oneAtATime()) session.listener.restart();
}

/** Lets the team speak up by itself. News about progress is only told into silence; the end of a run waits for it. */
export function reportToUser(event: Event) {

    if (!session) return;

    if (get().phase === 'listening' && !get().heard) void ask({ event });
    else if (event === 'finished') session.finished = true;
}

// A new language takes effect in the middle of the talk.
useVoiceLanguage.subscribe(() => {

    if (session && !get().muted && get().phase === 'listening') session.listener.restart();
});

registerPrivateReset(endTalk);
