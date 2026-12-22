// Where the agents' name tags go. A tag stands beside the model with a line to its part,
// like a balloon on a CAD drawing, so it covers neither the model, nor the tools that
// float over the canvas, nor another tag.

export interface Box {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

export interface Callout {
    key: string;
    /** The point on the part. */
    x: number;
    y: number;
    width: number;
    height: number;
    /** Where the tag is now; it stays there unless a better place is clearly closer. */
    at?: { x: number; y: number };
}

export interface Surroundings {
    /** The room tags may use. */
    frame: Box;
    /** The model on screen. */
    model: Box;
    /** Tools over the canvas. */
    obstacles: readonly Box[];
}

/** Between tags, and between a tag and a tool. */
const GAP = 6;

/** Between a tag and the model. */
const CLEAR = 20;

// What a place costs beside the length of its line, in px of line. Covering a tool or a
// tag is worse than any line; covering the model is worse than a long one. A line that runs
// behind another tag seems to belong to it, and lines that cross are hard to follow.
const cost = { hidden: 20000, model: 900, behind: 500, cross: 90, move: 0.35 };

interface Line {
    x: number;
    y: number;
    /** Where it meets its tag. */
    toX: number;
    toY: number;
}

function overlap(a: Box, b: Box, margin = 0) {

    const width = Math.min(a.right, b.right + margin) - Math.max(a.left, b.left - margin);

    const height = Math.min(a.bottom, b.bottom + margin) - Math.max(a.top, b.top - margin);

    return width > 0 && height > 0 ? width * height : 0;
}

/** From a point to the nearest point of a box. */
function reach(box: Box, x: number, y: number) {

    return Math.hypot(Math.max(box.left - x, 0, x - box.right), Math.max(box.top - y, 0, y - box.bottom));
}

/** Whether two lines cross; lines that only share an end do not. */
function cross(a: Line, b: Line) {

    const side = (line: Line, x: number, y: number) => Math.sign((line.toX - line.x) * (y - line.y) - (line.toY - line.y) * (x - line.x));

    return side(a, b.x, b.y) * side(a, b.toX, b.toY) < 0 && side(b, a.x, a.y) * side(b, a.toX, a.toY) < 0;
}

/** A line that enters a box and leaves it again crosses one of its diagonals. */
function through(line: Line, { left, top, right, bottom }: Box) {

    return cross(line, { x: left, y: top, toX: right, toY: bottom }) || cross(line, { x: left, y: bottom, toX: right, toY: top });
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(Math.max(min, max), value));

/** The top left corner of every tag. Tags are placed in order, so the first ones keep the best places. */
export function placeCallouts(callouts: readonly Callout[], { frame, model, obstacles }: Surroundings): Map<string, { x: number; y: number }> {

    const placed: Box[] = [];

    const lines: Line[] = [];

    const places = new Map<string, { x: number; y: number }>();

    for (const { key, x, y, width, height, at } of callouts) {

        const blocks = [...obstacles, ...placed];

        const area = width * height;

        // Only edges matter: beside the model, against a tool or against another tag.
        const lefts = [model.right + CLEAR, model.left - CLEAR - width, x - width / 2, ...blocks.flatMap((block) => [block.left - GAP - width, block.right + GAP])];

        const tops = [y - height / 2, model.top - CLEAR - height, model.bottom + CLEAR, ...blocks.flatMap((block) => [block.top - GAP - height, block.bottom + GAP])];

        let best: { box: Box; line: Line; price: number } | undefined;

        for (const wantedLeft of lefts)
            for (const wantedTop of tops) {

                const left = clamp(wantedLeft, frame.left, frame.right - width);

                const top = clamp(wantedTop, frame.top, frame.bottom - height);

                const box = { left, top, right: left + width, bottom: top + height };

                let price = reach(box, x, y) + (cost.model * overlap(box, model, CLEAR / 2)) / area;

                if (at) price += cost.move * Math.min(120, Math.hypot(left - at.x, top - at.y));

                // A hair of tolerance, so tags that touch their gap exactly do not count as overlapping.
                for (const block of blocks) price += (cost.hidden * overlap(box, block, GAP - 0.5)) / area;

                const line = { x, y, toX: clamp(x, box.left, box.right), toY: clamp(y, box.top, box.bottom) };

                for (const other of placed) if (through(line, other)) price += cost.behind;

                for (const other of lines) price += through(other, box) ? cost.behind : cross(line, other) ? cost.cross : 0;

                if (!best || price < best.price) best = { box, line, price };
            }

        if (!best) continue;

        placed.push(best.box);
        lines.push(best.line);
        places.set(key, { x: best.box.left, y: best.box.top });
    }

    return places;
}
