/** Colours of the stress map from calm to critical. The legend and the graphics card mix them the same way, in sRGB. */
export const ramp: readonly (readonly [at: number, color: string])[] = [
    [0, '#3a55c9'],
    [0.15, '#3b86f0'],
    [0.3, '#2bb5d8'],
    [0.45, '#35d39a'],
    [0.6, '#a5dd4a'],
    [0.73, '#f2cf3a'],
    [0.87, '#f58a2a'],
    [1, '#d62f27'],
];

const channels = (color: string) => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));

/** Red, green and blue from 0 to 255 at a share of the scale. */
export function colorAt(share: number): [number, number, number] {

    const at = Math.min(1, Math.max(0, share));

    const end = Math.max(
        1,
        ramp.findIndex(([stop]) => stop >= at),
    );

    const [from, a] = ramp[end - 1],
        [to, b] = ramp[end];

    const mix = (at - from) / (to - from);

    const [low, high] = [channels(a), channels(b)];

    return [0, 1, 2].map((k) => Math.round(low[k] + (high[k] - low[k]) * mix)) as [number, number, number];
}

/** For the legend. */
export const rampGradient = (direction = 'to right') => 'linear-gradient(' + direction + ', ' + ramp.map(([at, color]) => color + ' ' + at * 100 + '%').join(', ') + ')';

/** Pixels of a texture one row high, red, green, blue and alpha. */
export function rampPixels(width = 256) {

    const pixels = new Uint8Array(width * 4);

    for (let i = 0; i < width; i++) pixels.set([...colorAt(i / (width - 1)), 255], i * 4);

    return pixels;
}
