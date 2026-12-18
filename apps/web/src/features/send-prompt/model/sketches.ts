import type { SketchPart } from '@repo/types';

// Grok can complete several writes in one batch. Keep each new part visible for a beat.
export function sketchQueue(display: (part: SketchPart) => void) {

    const pending = new Map<string, SketchPart>();

    let timer: ReturnType<typeof setTimeout> | undefined;

    function next() {

        const part = pending.values().next().value;

        if (!part) {

            timer = undefined;

            return;
        }

        pending.delete(part.id);
        display(part);
        timer = setTimeout(next, 350);
    }

    return {
        add(part: SketchPart) {

            pending.set(part.id, part);

            if (timer === undefined) next();
        },
        clear() {

            clearTimeout(timer);
            timer = undefined;
            pending.clear();
        },
    };
}
