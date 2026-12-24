import crane from '../assets/crane.bin?url';
import rover from '../assets/rover.bin?url';

/** A machine that people see before they sign in. Both were made in this app, from these requests. */
interface Exhibit {
    /** The packed design, see `scripts/pack-machine.mjs`. */
    url: string;
    name: string;
    /** What the agents were asked for. The one for the crane was in Slovak. */
    request: string;
    /** The machine finished, before and without the scene. */
    note: string;
    /** For people who cannot see it. */
    alt: string;
}

export const exhibits: Exhibit[] = [
    {
        url: crane,
        name: 'Desk crane',
        request: 'Design a small desk crane with a slewing tower, a jib, a winch with a crank and a hook on a rope.',
        note: '10 parts',
        alt: 'A yellow desk crane made of ten parts, with a winch that lifts its hook.',
    },
    {
        url: rover,
        name: 'Four-wheel rover',
        request: 'Design a four-wheel electric rover that travels 5 meters within 10 seconds, climbs a 15-degree ramp and reaches the elevated platform without tipping over.',
        note: '5 parts',
        alt: 'A rover with four wheels drives up a ramp in a physics test and crosses the finish line at five meters.',
    },
];
