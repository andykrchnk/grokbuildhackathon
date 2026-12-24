import type { Group } from 'three';

/** Where the camera stands around the machine. Angles are in radians. */
export interface View {
    /** 0 looks along -Z, a quarter turn along -X. */
    turn: number;
    /** Above the horizon. */
    height: number;
    /** What the frame shows from top to bottom, in units of the stage. */
    span: number;
    /** The point in the middle of the frame. */
    target: [number, number, number];
}

export interface Note {
    text: string;
    /** The test that the machine was built for is passed. */
    passed?: boolean;
}

/** One machine and what it does on the stage. */
export interface Act {
    group: Group;
    /** Seconds until the next one. */
    duration: number;
    /** Before zero: where the act starts when it opens the show, with everything as in the still picture. */
    opening: number;
    /** Where it goes on once the opening has reached zero. */
    resume: number;
    /** A moment with the machine finished and at rest. */
    whole: number;
    view: (time: number) => View;
    /** Puts everything where it is at this moment. */
    pose: (time: number) => void;
    /** How far the ground has moved under the machine, in units of the stage. */
    ground: (time: number) => [x: number, y: number];
    /** What stands beside the request, such as a count or a measurement. */
    note: (time: number) => Note;
    setDark: (dark: boolean) => void;
    dispose: () => void;
}
