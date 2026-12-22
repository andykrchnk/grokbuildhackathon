import { beat } from './level';
import { pickVoice, sentencesOf } from './words';

// Reading aloud with the voices of the browser and the system. They cost nothing and need no
// key, but give no sound to measure, only the moment each word begins, and some not even that.

/** Characters per second of an ordinary voice, for when nothing else tells where it is. */
const PACE = 14.5;

/** Voices load a moment after the page; without any in that time there are none. */
function loadVoices() {

    const known = speechSynthesis.getVoices();

    if (known.length) return Promise.resolve(known);

    return new Promise<SpeechSynthesisVoice[]>((resolve) => {

        const done = () => {

            clearTimeout(timer);
            speechSynthesis.removeEventListener('voiceschanged', done);
            resolve(speechSynthesis.getVoices());
        };

        const timer = setTimeout(done, 1200);

        speechSynthesis.addEventListener('voiceschanged', done);
    });
}

const available = () => typeof speechSynthesis !== 'undefined';

/** Must run in a click: Safari only speaks later when it has spoken in one. */
export function warmUpVoice() {

    if (!available()) return;
    speechSynthesis.cancel();
    speechSynthesis.speak(new SpeechSynthesisUtterance(''));
    void loadVoices();
}

export interface SpeakOptions {
    text: string;
    language: string;
    /** How far the reading is, in characters of the text. */
    onProgress: (at: number) => void;
    /** Not called after stopping. `silent` when no voice could read the text and it was only shown. */
    onEnd: (silent: boolean) => void;
}

/** Reads a text aloud, sentence by sentence. Returns how to stop it. */
export function speak({ text, language, onProgress, onEnd }: SpeakOptions) {

    const sentences = sentencesOf(text, language);

    let stopped = false;

    let ticker: ReturnType<typeof setInterval> | undefined;

    // Chrome forgets an utterance nobody holds on to, and then never says that it ended.
    let current: SpeechSynthesisUtterance | undefined;

    const read = (index: number, voice: SpeechSynthesisVoice | undefined) => {

        const sentence = sentences[index];

        if (stopped) return;

        if (!sentence) return onEnd(!voice);

        const { text: words, start } = sentence;

        let began = 0;

        let exact = false;

        let over = false;

        let last = -1;

        const reach = (at: number) => {

            if (stopped || over || at <= last) return;
            last = at;

            const length = /^[\p{L}\p{N}]+/u.exec(words.slice(at))?.[0].length ?? 0;

            // Longer words carry more weight.
            if (length) beat(0.45 + Math.min(0.5, length / 16));
            onProgress(start + at);
        };

        const next = () => {

            if (over) return;
            over = true;
            clearInterval(ticker);
            read(index + 1, voice);
        };

        const begin = () => {

            if (began || stopped || over) return;
            began = performance.now();

            // Goes on at an ordinary pace until the voice reports its words itself.
            ticker = setInterval(() => {

                const at = ((performance.now() - began) / 1000) * PACE;

                if (!exact) {

                    const word = [...words.slice(0, Math.ceil(at) + 1).matchAll(/(?<![\p{L}\p{N}])[\p{L}\p{N}]/gu)].at(-1);

                    if (word) reach(word.index);
                }

                // Shown without a voice, or a voice that never says it is done.
                if (at > words.length * (voice ? 2.5 : 1) + (voice ? 60 : 4)) next();
            }, 60);
        };

        if (!voice) return begin();

        const asked = performance.now();

        // A browser that refuses to speak ends at once and says nothing about it. The text
        // must not flash by then, so the rest is shown at the pace of a voice.
        const showInstead = () => {

            if (over || stopped) return;
            over = true;
            clearInterval(ticker);
            read(index, undefined);
        };

        const ended = () => (!began && performance.now() - asked < 300 ? showInstead() : next());

        current = new SpeechSynthesisUtterance(words);
        current.voice = voice;
        current.lang = voice.lang;
        current.rate = 1.04;
        current.onstart = begin;
        current.onboundary = ({ name, charIndex }) => {

            if (name && name !== 'word') return;
            exact = true;
            reach(charIndex);
        };

        current.onend = ended;
        current.onerror = ended;
        speechSynthesis.speak(current);

        // Speech that was refused or got stuck must not hold the conversation up.
        setTimeout(() => {

            if (began || over || stopped) return;
            showInstead();
            speechSynthesis.cancel();
        }, 4000);
    };

    if (available()) {

        speechSynthesis.cancel();
        void loadVoices().then((voices) => read(0, pickVoice(voices, language)));
    } else queueMicrotask(() => read(0, undefined));

    return () => {

        stopped = true;
        clearInterval(ticker);
        current = undefined;

        if (available()) speechSynthesis.cancel();
    };
}
