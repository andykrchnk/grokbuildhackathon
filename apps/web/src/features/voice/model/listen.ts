import { beat } from './level';

// The browser turns speech into text. TypeScript does not know this API yet, and Chrome and
// Safari still have it under its old name.

interface RecognitionEvent {
    results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
}

interface Recognition {
    lang: string;
    continuous: boolean;
    interimResults: boolean;
    onresult: ((event: RecognitionEvent) => void) | null;
    onerror: ((event: { error: string }) => void) | null;
    onend: (() => void) | null;
    start(): void;
    abort(): void;
}

type Constructor = new () => Recognition;

function recognitionClass() {

    const { SpeechRecognition, webkitSpeechRecognition } = window as { SpeechRecognition?: Constructor; webkitSpeechRecognition?: Constructor };

    return SpeechRecognition ?? webkitSpeechRecognition;
}

/** Phones give the microphone to one listener at a time, and it hears nothing while the phone speaks. */
export const oneAtATime = () => matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;

const problems: Record<string, string> = {
    'not-allowed': 'The microphone is blocked. Allow it for this site in the browser and try again.',
    'service-not-allowed': 'Speech recognition is turned off in this browser or system. Turn on dictation and try again.',
    'audio-capture': 'No microphone was found. Connect one and try again.',
    network: 'This browser could not reach its speech recognition. Try Chrome, Edge or Safari.',
    'language-not-supported': 'This browser does not understand the chosen language. Pick another one.',
};

export const unsupported = 'This browser cannot listen. Use Chrome, Edge or Safari.';

export interface ListenOptions {
    language: () => string;
    /** Everything heard since the start or the last restart; `settled` when the browser will not change it any more. */
    onText: (text: string, settled: boolean) => void;
    /** Listening ended for good. */
    onProblem: (message: string) => void;
}

export interface Listener {
    /** Forgets what was heard and listens again, in the language chosen now. */
    restart(): void;
    pause(): void;
}

/** So many recognitions in a row that end at once mean that it does not work here. */
const GIVE_UP = 6;

/** Listens until it is paused. The browser ends a recognition by itself after a while; the next one goes on where it stopped. */
export function listen({ language, onText, onProblem }: ListenOptions): Listener {

    let running: Recognition | undefined;

    let timer: ReturnType<typeof setTimeout> | undefined;

    let kept = '';

    let quick = 0;

    const pause = () => {

        clearTimeout(timer);

        const old = running;

        running = undefined;
        old?.abort();
    };

    const fail = (message: string) => {

        pause();
        onProblem(message);
    };

    const start = () => {

        const Recognition = recognitionClass();

        if (!Recognition) return fail(unsupported);

        const recognition = new Recognition();

        const began = Date.now();

        let current = '';

        recognition.lang = language();
        recognition.interimResults = true;

        // Phones repeat earlier words in a continuous recognition, so there every phrase gets its own.
        recognition.continuous = !oneAtATime();

        recognition.onresult = ({ results }) => {

            if (running !== recognition) return;

            const heard = Array.from(results);

            current = heard
                .map((result) => result[0]?.transcript.trim())
                .filter(Boolean)
                .join(' ');

            // Without a level meter, as on phones, new words still move the picture.
            beat(0.6);
            onText(
                [kept, current].filter(Boolean).join(' '),
                heard.every((result) => result.isFinal),
            );
        };

        recognition.onerror = ({ error }) => {

            // Silence and restarts are no problem.
            if (running === recognition && problems[error]) fail(problems[error]);
        };

        recognition.onend = () => {

            if (running !== recognition) return;
            quick = Date.now() - began < 700 && !current ? quick + 1 : 0;

            if (quick >= GIVE_UP) return fail(problems.network!);
            kept = [kept, current].filter(Boolean).join(' ');
            running = undefined;
            timer = setTimeout(start, 120);
        };

        running = recognition;

        try {

            recognition.start();
        } catch {

            // Another recognition is still closing its microphone.
            running = undefined;
            timer = setTimeout(start, 300);
        }
    };

    return {
        restart() {

            pause();
            kept = '';
            quick = 0;
            // The microphone of the last recognition needs a moment to close.
            timer = setTimeout(start, 60);
        },
        pause,
    };
}

/** Asks for the microphone and measures how loud it is. Undefined where only the recognition may have it. */
export async function openMicrophone() {

    if (oneAtATime()) return undefined;

    if (!navigator.mediaDevices?.getUserMedia) throw new Error(unsupported);

    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }).catch((error: unknown) => {

        throw new Error(error instanceof DOMException && error.name === 'NotFoundError' ? problems['audio-capture'] : problems['not-allowed'], { cause: error });
    });

    const context = new AudioContext();

    const analyser = context.createAnalyser();

    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);
    void context.resume();

    const samples = new Float32Array(analyser.fftSize);

    return {
        /** From 0 in a quiet room to 1 for a loud voice. */
        read() {

            analyser.getFloatTimeDomainData(samples);

            let sum = 0;

            for (const sample of samples) sum += sample * sample;

            const decibels = 10 * Math.log10(sum / samples.length + 1e-10);

            return Math.max(0, Math.min(1, (decibels + 52) / 38));
        },
        mute(muted: boolean) {

            for (const track of stream.getTracks()) track.enabled = !muted;
        },
        close() {

            for (const track of stream.getTracks()) track.stop();
            void context.close();
        },
    };
}

export type Microphone = Awaited<ReturnType<typeof openMicrophone>>;
