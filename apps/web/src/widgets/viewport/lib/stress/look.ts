import { useMemo } from 'react';

import { useTheme } from '@/shared/components/theme';

// Colours of everything that stands on a tested part. The heat map goes from blue over green
// and yellow to red, so loads take the one hue it never has and holds take none at all.
// An outline in the colour of the page keeps both readable on any colour of the map.

interface Shades {
    load: string;
    hold: string;
    /** Outline of a mark, and the ink on one. */
    halo: string;
    /** The one blue: what is picked, and the part that is being worked on. */
    accent: string;
    /** Outline of the part before it bends. */
    rest: string;
    /** Outline of the parts that step back. */
    ghost: string;
}

export const shades: Record<'light' | 'dark', Shades> = {
    light: { load: '#7d2a94', hold: '#262b34', halo: '#ffffff', accent: '#2f6fed', rest: '#3b414c', ghost: '#6d7480' },
    dark: { load: '#f0c3ff', hold: '#f4f5f7', halo: '#0b0c0e', accent: '#4d8dff', rest: '#d5dae3', ghost: '#8b93a1' },
};

/** The same colours for the page, following the theme. */
export const ink = Object.fromEntries(
    (Object.keys(shades.light) as (keyof Shades)[]).map((name) => [name, 'light-dark(' + shades.light[name] + ', ' + shades.dark[name] + ')']),
) as unknown as Shades;

export function useShades() {

    const { dark } = useTheme();

    return useMemo(() => shades[dark ? 'dark' : 'light'], [dark]);
}

/** Red, green and blue from 0 to 1 as the screen shows them. The shaders of the test skip the scene's lighting and colour management. */
export function screenColor(hex: string): [number, number, number] {

    return [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255) as [number, number, number];
}
