import { useEffect, useRef, useState } from 'react';

import { useVoiceLanguage } from './language';
import { followLevel } from './level';
import { listen, openMicrophone } from './listen';
import { appendDictation } from './words';

/** Dictation ends by itself after this long without a word. */
const SILENCE = 15000;

/** Writes what the user says into a draft. Typing in between is kept, and dictation goes on behind it. */
export function useDictation({ value, onChange }: { value: string; onChange: (value: string) => void }) {

    const [on, setOn] = useState(false);

    const [problem, setProblem] = useState('');

    const session = useRef<{ base: string; written: string; restart: () => void; stop: () => void } | null>(null);

    const latest = useRef({ value, onChange });

    latest.current = { value, onChange };

    const stop = () => {

        session.current?.stop();
        session.current = null;
        setOn(false);
    };

    const start = async () => {

        stop();
        setProblem('');
        setOn(true);

        let closed = false;

        let silence: ReturnType<typeof setTimeout> | undefined;

        let release = () => {};

        const rest = () => {

            clearTimeout(silence);
            silence = setTimeout(stop, SILENCE);
        };

        const listener = listen({
            language: () => useVoiceLanguage.getState().language,
            onText: (text) => {

                if (!session.current) return;
                rest();
                session.current.written = appendDictation(session.current.base, text);
                latest.current.onChange(session.current.written);
            },
            onProblem: (message) => {

                stop();
                setProblem(message);
            },
        });

        const unlisten = useVoiceLanguage.subscribe(() => {

            if (session.current) session.current.base = latest.current.value;
            listener.restart();
        });

        session.current = {
            base: latest.current.value,
            written: latest.current.value,
            restart: listener.restart,
            stop: () => {

                closed = true;
                clearTimeout(silence);
                unlisten();
                listener.pause();
                release();
            },
        };

        try {

            const microphone = await openMicrophone();

            if (closed) return microphone?.close();

            const unfollow = followLevel(microphone?.read);

            release = () => {

                unfollow();
                microphone?.close();
            };

            listener.restart();
            rest();
        } catch (error) {

            if (closed) return;
            stop();
            setProblem(error instanceof Error ? error.message : 'The microphone could not be opened.');
        }
    };

    // The user typed, or took a suggestion: the next words go behind that.
    useEffect(() => {

        const current = session.current;

        if (!current || value === current.written) return;
        current.base = value;
        current.written = value;
        current.restart();
    }, [value]);

    useEffect(
        () => () => {

            session.current?.stop();
            session.current = null;
        },
        [],
    );

    return { on, problem, toggle: () => (on ? stop() : void start()), stop, dismiss: () => setProblem('') };
}
