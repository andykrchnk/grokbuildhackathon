import { motionValue } from 'motion/react';

// How loud it is right now, from 0 to 1. While the user speaks this is the microphone. The
// browser does not hand out the sound of its own voice, so while the app speaks every word
// gives one beat.

export const voiceLevel = motionValue(0);

/** Seconds for a beat to fade by a factor of e. */
const FADE = 0.16;

let pulse = 0;

export function beat(strength: number) {

    pulse = Math.max(pulse, Math.min(1, strength));
}

/** Moves the level every frame until the returned function is called. `read` is the microphone, when there is one. */
export function followLevel(read?: () => number) {

    let frame = 0;

    let before = performance.now();

    const step = (now: number) => {

        const seconds = Math.min(0.1, (now - before) / 1000);

        before = now;
        pulse *= Math.exp(-seconds / FADE);

        const target = Math.max(pulse, read?.() ?? 0);

        const current = voiceLevel.get();

        // Up at once, down softly, the way a level meter falls.
        voiceLevel.set(current + (target - current) * (1 - Math.exp(-seconds / (target > current ? 0.03 : 0.14))));
        frame = requestAnimationFrame(step);
    };

    frame = requestAnimationFrame(step);

    return () => {

        cancelAnimationFrame(frame);
        pulse = 0;
        voiceLevel.set(0);
    };
}
