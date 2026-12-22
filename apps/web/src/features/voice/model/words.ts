// Everything that only needs text: what was said by whom, which word is being read, which
// voice reads it.

const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const wordsOf = (text: string) => [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((match) => ({ word: fold(match[0]), at: match.index }));

/** Words that cut in at once, without waiting for more of them. */
const interruptions = new Set('stop wait hold pause stoj pockaj dost ticho prestan cekej halt warte moment espera para attends arrete aspetta czekaj varj'.split(' '));

/** So many words in a row that the app did not say are the user's, not a misheard echo. */
const FRESH = 3;

/** How many of the app's words the recognition may miss between two it caught. */
const REACH = 3;

/**
 * What the user said while the app was speaking. The microphone also hears the loudspeaker,
 * so words that follow the app's own are left out. Empty when it only heard itself.
 */
export function withoutEcho(heard: string, spoken: string): string {

    if (!spoken) return heard.trim();

    const own = wordsOf(spoken).map(({ word }) => word);

    const words = wordsOf(heard);

    // A single word proves nothing, both sides say "the". Two that follow each other in the
    // app's own text are its echo.
    const follows = (index: number) => {

        const [word, after] = [words[index]?.word, words[index + 1]?.word];

        return after !== undefined && own.some((other, at) => other === word && own.slice(at + 1, at + 1 + REACH).includes(after));
    };

    let first: number | undefined;

    let count = 0;

    for (const [index, { word, at }] of words.entries()) {

        if (follows(index) || follows(index - 1)) {

            first = undefined;
            count = 0;
            continue;
        }

        first ??= at;
        count++;

        if (count >= FRESH || (interruptions.has(word) && !own.includes(word))) return heard.slice(first).trim();
    }

    return '';
}

export interface Sentence {
    text: string;
    /** Where it begins in the whole text. */
    start: number;
}

/** Sentences are read one by one: browsers cut long speech off, and the caption shows one at a time. */
export function sentencesOf(text: string, language?: string): Sentence[] {

    const parts = [...new Intl.Segmenter(language, { granularity: 'sentence' }).segment(text)];

    return parts.flatMap(({ segment, index }) => {

        const trimmed = segment.trim();

        return trimmed ? [{ text: trimmed, start: index + segment.indexOf(trimmed) }] : [];
    });
}

/** The sentence being read at a character of the whole text. */
export function sentenceAt(text: string, at: number, language?: string): Sentence {

    return sentencesOf(text, language).findLast(({ start }) => start <= at) ?? { text, start: 0 };
}

export interface SpokenMention {
    kind: 'part' | 'agent';
    /** The part's or agent's own name. */
    name: string;
    start: number;
    end: number;
}

/** Finds where in the text each part and agent is named, in the order they are read. */
export function locateMentions(text: string, mentions: readonly { text: string; kind: 'part' | 'agent'; name: string }[]): SpokenMention[] {

    const taken: SpokenMention[] = [];

    for (const { text: words, kind, name } of mentions) {

        // The same words can name a part twice; each mention takes the next place that is free.
        for (let start = text.indexOf(words); start >= 0; start = text.indexOf(words, start + 1)) {

            const end = start + words.length;

            if (taken.some((other) => start < other.end && other.start < end)) continue;
            taken.push({ kind, name, start, end });
            break;
        }
    }

    return taken.sort((a, b) => a.start - b.start);
}

type Voice = Pick<SpeechSynthesisVoice, 'lang' | 'name' | 'default'>;

// Joke and robot voices that macOS lists beside the real ones.
const novelty =
    /^(?:albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|fred|junior|ralph|kathy|eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley)\b/i;

/** The most natural installed voice for a language; undefined when none speaks it. */
export function pickVoice<T extends Voice>(voices: readonly T[], language: string): T | undefined {

    const wanted = language.toLowerCase();

    const base = wanted.split('-')[0];

    const score = ({ lang, name, default: preferred }: T) =>
        (novelty.test(name) ? -20 : 0) +
        (/natural|premium|neural|siri/i.test(name) ? 8 : /enhanced|google/i.test(name) ? 6 : 0) +
        (lang.replace('_', '-').toLowerCase() === wanted ? 3 : 0) +
        (preferred ? 1 : 0);

    return voices.filter((voice) => voice.lang.toLowerCase().split(/[-_]/)[0] === base).sort((a, b) => score(b) - score(a))[0];
}

/** Puts dictated words behind what is already written. */
export function appendDictation(written: string, dictated: string) {

    const text = dictated.trim();

    if (!text) return written;

    const start = !written.trim() || /[.!?…]\s*$/.test(written) || /\n\s*$/.test(written);

    return written + (written && !/\s$/.test(written) ? ' ' : '') + (start ? text.charAt(0).toUpperCase() + text.slice(1) : text);
}
