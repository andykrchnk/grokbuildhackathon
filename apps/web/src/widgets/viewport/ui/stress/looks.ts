import { useEffect, useMemo } from 'react';
import { Color, LineBasicMaterial } from 'three';

import type { PreparedPart } from '@/entities/assembly';

import { useShades } from '../../lib/stress/look';

type Look = PreparedPart['look'];

/** What a part that steps back fades towards. */
const mist = { light: new Color('#dfe2e7'), dark: new Color('#34373d') };

const ghosts = { light: new WeakMap<Look, Look>(), dark: new WeakMap<Look, Look>() };

/** A part that steps back: a clear shell with a hint of its own colour, without gloss or pattern. */
export function ghostLook(look: Look, dark: boolean): Look {

    const theme = dark ? 'dark' : 'light';

    const known = ghosts[theme].get(look);

    if (known) return known;

    const ghost: Look = {
        ...look,
        color: '#' + new Color(look.color).lerp(mist[theme], 0.7).getHexString(),
        pattern: 'plain',
        relief: 0,
        metalness: 0,
        roughness: 1,
        anisotropy: 0,
        clearcoat: 0,
        clearcoatRoughness: 0,
        opacity: 0.04,
    };

    ghosts[theme].set(look, ghost);

    return ghost;
}

/** Lines for the edges of the parts that step back, and of the tested part as it stands without a load. */
export function useStressLines() {

    const shades = useShades();

    const lines = useMemo(() => {

        const create = (opacity: number) => new LineBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false, opacity });

        return { ghost: create(0.16), rest: create(0) };
    }, []);

    useEffect(() => {

        lines.ghost.color.set(shades.ghost);
        lines.rest.color.set(shades.rest);
    }, [lines, shades]);

    useEffect(
        () => () => {

            lines.ghost.dispose();
            lines.rest.dispose();
        },
        [lines],
    );

    return lines;
}
