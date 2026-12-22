// The tags are on the page and their places come from the canvas. Two React trees share this.

export interface Tag {
    root: HTMLElement;
    label: HTMLElement;
    lines: SVGPathElement[];
    dot: SVGCircleElement;
    /** The marks it names; none for the tag of the highest stress. */
    marks: readonly string[];
    /** Measured when the tag gets a place. */
    size: { width: number; height: number };
    /** The end of its line on the screen. */
    point: { x: number; y: number };
    /** Pixels around it that the line leaves free, so it does not cover a pad. */
    free: number;
    at?: { x: number; y: number };
    want?: { x: number; y: number };
}

/** Key of the tag at the highest stress. */
export const PEAK = 'peak';

export const tags = new Map<string, Tag>();

/** The little tag at the pointer. */
export const probe: { root: HTMLElement | null; value: HTMLElement | null; name: HTMLElement | null } = { root: null, value: null, name: null };

export function hideProbe() {

    if (probe.root) probe.root.style.opacity = '0';
}
