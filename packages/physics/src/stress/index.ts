import { isLoose, listFaces, locatePoints, testStress } from './stress.ts';

export type { StressAnswer, StressProblem } from './stress.ts';

/** Strength of a single part under a steady load, by finite elements. */
export const $$stress = { test: testStress, faces: listFaces, locate: locatePoints, isLoose } as const;
