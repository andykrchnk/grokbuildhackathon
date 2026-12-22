/** Groups of numbers that belong together. Each number points at a lower one of its group, and the lowest at itself. */
export const separate = (count: number) => new Uint32Array(count).map((_, i) => i);

/** The lowest number of a group. Shortens the way there for the next time. */
export function firstOf(links: Uint32Array, i: number) {

    while (links[i] !== i) i = links[i] = links[links[i]];

    return i;
}

/** Makes one group of two. */
export function link(links: Uint32Array, i: number, j: number) {

    const [a, b] = [firstOf(links, i), firstOf(links, j)];

    links[Math.max(a, b)] = Math.min(a, b);
}
