import { z } from 'zod';

import { IdentifierZod } from './common.ts';
import { Vector3Zod } from './geometry.ts';
import { GradeIdZod, StrengthZod } from './strength.ts';

// Points are millimetres in the part's own frame, the numbers its drawing uses. Forces are newtons along
// the same axes, torques newton metres. A point stands for the whole face it lies on.

const PointsZod = z.array(Vector3Zod).min(1).max(12);

const place = { id: IdentifierZod, label: z.string().trim().min(1).max(60).optional(), on: PointsZod };

/**
 * fixed: welded or bolted down, cannot move at all.
 * slides: can slide along the face or turn in the hole, but not leave it.
 * rests: only stands on the face, so it can also lift off.
 */
export const HoldKindZod = z.enum(['fixed', 'slides', 'rests']);
export type HoldKind = z.infer<typeof HoldKindZod>;

export const HoldZod = z.object({ ...place, kind: HoldKindZod });
export type Hold = z.infer<typeof HoldZod>;

const ForceZod = Vector3Zod.refine(({ x, y, z }) => Math.hypot(x, y, z) > 0 && Math.hypot(x, y, z) <= 1e9, 'Expected a force between 0 and 1e9 N');

export const LoadZod = z.discriminatedUnion('kind', [
    /** Spread evenly over the faces. In a hole it presses like a pin. */
    z.object({ ...place, kind: z.literal('force'), force: ForceZod, through: Vector3Zod.optional() }),
    /** On one small round spot. */
    z.object({ ...place, on: PointsZod.max(1), kind: z.literal('spot'), force: ForceZod, radiusMm: z.number().positive().max(1e4) }),
    /** Straight into the faces, like air in a tank. Negative pulls. */
    z.object({
        ...place,
        kind: z.literal('pressure'),
        pressureMPa: z
            .number()
            .min(-1e5)
            .max(1e5)
            .refine((value) => value !== 0, 'Expected a pressure'),
    }),
    z.object({ ...place, kind: z.literal('torque'), torque: Vector3Zod.refine(({ x, y, z }) => Math.hypot(x, y, z) > 0 && Math.hypot(x, y, z) <= 1e9, 'Expected a torque') }),
]);
export type Load = z.infer<typeof LoadZod>;

/** What holds one part, what pushes on it and what it has to survive. */
export const StressTestZod = z.object({
    id: IdentifierZod,
    name: z.string().trim().min(1).max(80),
    partId: IdentifierZod,
    /** Overrides the grade that the part's material name stands for. */
    grade: GradeIdZod.optional(),
    /** Share of the strength that is left next to welds, between print layers and the like. */
    allowance: z.number().min(0.05).max(1).optional(),
    requiredSafety: z.number().min(1).max(100),
    maxDeflectionMm: z.number().positive().max(1e6).optional(),
    holds: z.array(HoldZod).min(1).max(12),
    loads: z.array(LoadZod).max(12),
    /** Adds the part's own weight: gravity in m/s² along the part's axes. */
    gravity: Vector3Zod.optional(),
});
export type StressTest = z.infer<typeof StressTestZod>;

/** Why a figure is rougher than usual. */
export const DoubtZod = z.object({
    kind: z.enum(['corner', 'hold', 'small', 'detail', 'moves', 'lifts', 'loose', 'soft']),
    text: z.string().min(1).max(300),
});
export type Doubt = z.infer<typeof DoubtZod>;

/** Where a hold or a load really acts, for its label and its mark in the viewer. */
export const StressPlaceZod = z.object({
    /** ID of the hold or load. */
    id: IdentifierZod,
    /** Such as "Hole Ø8 mm". */
    name: z.string().min(1).max(120),
    at: Vector3Zod,
    /** Which way a flat face looks. */
    normal: Vector3Zod.optional(),
    /** Middle line of a hole or a round face. */
    axis: Vector3Zod.optional(),
    /** Numbers of the faces, the same as in the field. */
    faces: z.array(z.int().nonnegative()).min(1).max(12),
});
export type StressPlace = z.infer<typeof StressPlaceZod>;

export const AppliedZod = z.object({ value: z.number().nonnegative(), unit: z.enum(['N', 'N·m', 'MPa']) });

/** Everything measured with the loads exactly as set. All of it but the safety figures grows in step with the loads. */
export const StressFiguresZod = z.object({
    /** What the calculation used, after the allowance. */
    strength: StrengthZod.extend({ name: z.string().min(1) }),
    /** Highest stress. For a brittle material this is the pull that would be as bad as the worst pull or push. */
    peakMPa: z.number().nonnegative(),
    /** Distortion bends a tough material for good. A brittle one is pulled apart or crushed. */
    peakBy: z.enum(['distortion', 'pull', 'push']),
    peakAt: Vector3Zod,
    /** Where that is, in words. */
    peakOn: z.string().min(1).max(200),
    /** Strength divided by the highest stress. */
    safety: z.number().nonnegative(),
    deflectionMm: z.number().nonnegative(),
    deflectionAt: Vector3Zod,
    /** Everything that pushes, added up. Absent when only the own weight does. */
    applied: AppliedZod.optional(),
    /** Newtons for every millimetre that the loaded faces give way. */
    stiffnessNPerMm: z.number().nonnegative().optional(),
    /** How many times these loads the part could take before it suddenly buckles. Absent when it never would. */
    buckling: z.number().positive().optional(),
    /** Lowest frequencies at which the held part rings. */
    frequenciesHz: z.array(z.number().nonnegative()).max(3),
    massG: z.number().nonnegative(),
    volumeMm3: z.number().nonnegative(),
    /** From one corner of its box to the opposite one. */
    sizeMm: z.number().positive(),
    places: z.array(StressPlaceZod).max(24),
    reactions: z.array(
        z.object({
            hold: IdentifierZod,
            forceN: Vector3Zod,
            /** About the middle of the held faces. */
            momentNm: Vector3Zod,
            /** Share of a resting face that still touches. */
            touching: z.number().min(0).max(1).optional(),
        }),
    ),
    /** Share of the volume in ten bands of stress, from nothing to the limit. The last one holds everything above 90%. */
    use: z.array(z.number().min(0).max(1)).length(10),
    check: z.object({
        cells: z.int().positive(),
        cellMm: z.number().positive(),
        /** Cells across the wall of the part, on average. */
        across: z.number().nonnegative(),
        /** How far the highest stress moved between a coarser and this grid, as a share. */
        change: z.number().nonnegative(),
        ms: z.number().nonnegative(),
    }),
    doubts: z.array(DoubtZod).max(8),
});
export type StressFigures = z.infer<typeof StressFiguresZod>;

export const StressRecordZod = StressTestZod.extend({
    figures: StressFiguresZod,
    /** Shape and density of the part that was tested. */
    fingerprint: z.string().min(1).max(100),
    testedAt: z.iso.datetime(),
    /** Who set it up. It stays the test of a person when the agent repeats it. */
    author: z.enum(['user', 'agent']),
});
export type StressRecord = z.infer<typeof StressRecordZod>;

/** A saved test, with whether the part has changed since. */
export const StressReportZod = StressRecordZod.extend({ stale: z.boolean() });
export type StressReport = z.infer<typeof StressReportZod>;

/** Colours and bending for the viewer. Numbers are packed as little-endian integers in base64. */
export const StressFieldZod = z.object({
    points: z.int().positive(),
    /** Unsigned 16-bit x, y, z per point. Millimetres = low + value / 65535 × span. */
    position: z.string(),
    low: Vector3Zod,
    span: Vector3Zod,
    /** Unsigned 16-bit, or 32-bit above 65 535 points, three per triangle. Every face of the part has its own points. */
    triangles: z.string(),
    /** Unsigned 16-bit per triangle: which face of the part it belongs to. */
    faces: z.string(),
    /** What every face is called, by its number. */
    names: z.array(z.string()),
    /** Unsigned 16-bit per point. MPa = value / 65535 × peak. */
    stress: z.string(),
    peakMPa: z.number().nonnegative(),
    /** Signed 16-bit x, y, z per point. Millimetres = value / 32767 × reach. */
    move: z.string(),
    reachMm: z.number().nonnegative(),
});
export type StressField = z.infer<typeof StressFieldZod>;

/** A face as the calculation sees it. */
export const StressFaceZod = z.object({
    kind: z.enum(['flat', 'hole', 'round', 'curved']),
    /** A point on the face, ready to hold or load it. */
    at: Vector3Zod,
    normal: Vector3Zod.optional(),
    axis: Vector3Zod.optional(),
    radiusMm: z.number().positive().optional(),
    areaMm2: z.number().positive(),
});
export type StressFace = z.infer<typeof StressFaceZod>;

/** A test that the app thought up from how the part is joined to the others. */
export const StressSetupZod = StressTestZod.omit({ id: true }).extend({
    /** The material's name does not say how strong it is, so somebody has to pick a grade first. */
    needsGrade: z.boolean(),
});
export type StressSetup = z.infer<typeof StressSetupZod>;

export const StressRunZod = z.object({ report: StressReportZod, field: StressFieldZod });
export type StressRun = z.infer<typeof StressRunZod>;

export interface StressRule {
    id: 'strength' | 'deflection' | 'buckling';
    value: number;
    limit: number;
    unit: '×' | 'mm';
    passed: boolean;
}

export interface StressVerdict {
    passed: boolean;
    /** The figures are too rough to tell, for the reasons in `doubts`. */
    rough: boolean;
    /** What makes the figures rougher than usual at this load. */
    doubts: Doubt[];
    safety: number;
    peakMPa: number;
    deflectionMm: number;
    buckling?: number;
    rules: StressRule[];
    /** Largest multiple of the set loads that still passes every rule. */
    reach: number;
    /** Multiple of the set loads at which the material gives way. */
    limit: number;
}

/** Decimals that a safety factor is worth. */
const placesOf = (safety: number) => (safety < 10 ? 2 : safety < 100 ? 1 : 0);

/** A safety factor as people get to see it, the same everywhere. Rounded down, so that 1.999 never passes for 2. */
export function roundSafety(safety: number) {

    const step = 10 ** placesOf(safety);

    // 2.4 is stored as a hair less than that.
    return Number.isFinite(safety) ? Math.floor(safety * step + 1e-6) / step : safety;
}

/** Above this nobody asks how much more. */
export const PLENTY = 1000;

/** A safety factor to read. It keeps its decimals, so it does not jump while it changes. */
export const showSafety = (safety: number) => (safety < PLENTY ? roundSafety(safety).toFixed(placesOf(safety)) : '>' + PLENTY);

type Rules = Pick<StressTest, 'requiredSafety' | 'maxDeflectionMm'>;

/** With this many times the reserve that is needed, it does not matter how high the stress in one spot really gets. */
const AMPLE = 5;

/** Doubts that only say how high the stress in one spot gets: in a sharp corner, at the rim of a hold or beside a small hole. */
const spots: Doubt['kind'][] = ['corner', 'hold', 'small'];

const percent = (share: number) => Math.round(share * 100) + '%';

/** The calculation is made for small movements, so a part that bends or stretches far gets doubts of its own. They come and go with the load. */
function strainsOf({ peakMPa, deflectionMm, sizeMm, strength }: StressFigures, times: number): Doubt[] {

    const moves = (deflectionMm * times) / sizeMm,
        stretches = (peakMPa * times) / (strength.youngGPa * 1000);

    return [
        ...(moves > 0.1
            ? [
                  {
                      kind: 'moves' as const,
                      text: 'The part moves by ' + percent(moves) + ' of its size. The calculation is made for small movements, so the real shape and stress will differ.',
                  },
              ]
            : []),
        ...(stretches > 0.05
            ? [
                  {
                      kind: 'soft' as const,
                      text: 'The material stretches by ' + percent(stretches) + '. Soft materials get stiffer or softer long before that, so this is only a guide.',
                  },
              ]
            : []),
    ];
}

/** Judges a test with every load multiplied. The answer is linear, so nothing has to be calculated again. */
export function judgeStress({ requiredSafety, maxDeflectionMm }: Rules, figures: StressFigures, times = 1): StressVerdict {

    const safety = figures.safety / times,
        deflectionMm = figures.deflectionMm * times,
        buckling = figures.buckling && figures.buckling / times;

    const rules: StressRule[] = [{ id: 'strength', value: safety, limit: requiredSafety, unit: '×', passed: safety >= requiredSafety }];

    if (maxDeflectionMm) rules.push({ id: 'deflection', value: deflectionMm, limit: maxDeflectionMm, unit: 'mm', passed: deflectionMm <= maxDeflectionMm });

    if (buckling) rules.push({ id: 'buckling', value: buckling, limit: requiredSafety, unit: '×', passed: buckling >= requiredSafety });

    const doubts = [...figures.doubts, ...strainsOf(figures, times)];

    return {
        passed: rules.every((rule) => rule.passed),
        rough: doubts.some(({ kind }) => !spots.includes(kind) || safety < requiredSafety * AMPLE),
        doubts,
        safety,
        peakMPa: figures.peakMPa * times,
        deflectionMm,
        ...(buckling && { buckling }),
        rules,
        reach: Math.min(
            figures.safety / requiredSafety,
            maxDeflectionMm && figures.deflectionMm ? maxDeflectionMm / figures.deflectionMm : Infinity,
            figures.buckling ? figures.buckling / requiredSafety : Infinity,
        ),
        limit: Math.min(figures.safety, figures.buckling ?? Infinity),
    };
}
