import { z } from 'zod';

import type { MaterialPresetId } from './design.ts';

/** How a material takes a load. Typical room-temperature values, on the careful side of the usual range. */
export const StrengthZod = z.object({
    /** Stiffness (Young's modulus). */
    youngGPa: z.number().positive(),
    poisson: z.number().min(0).max(0.49),
    /** Stress at which a tough material stays bent, or at which a brittle one cracks when pulled. */
    limitMPa: z.number().positive(),
    /** Stress at which it tears apart. */
    ultimateMPa: z.number().positive().optional(),
    /** Stress at which a brittle material is crushed. */
    crushMPa: z.number().positive().optional(),
    /** Cracks without bending first, so only the strongest pull and push count. */
    brittle: z.boolean().optional(),
});
export type Strength = z.infer<typeof StrengthZod>;

export interface Grade extends Strength {
    id: string;
    name: string;
    /** What the numbers assume, when that is easy to get wrong. */
    note?: string;
}

const list = [
    { id: 'steel-s235', name: 'Steel S235', youngGPa: 205, poisson: 0.29, limitMPa: 235, ultimateMPa: 360 },
    { id: 'steel-s355', name: 'Steel S355', youngGPa: 205, poisson: 0.29, limitMPa: 355, ultimateMPa: 470 },
    { id: 'steel-4140', name: 'Alloy steel 4140', youngGPa: 205, poisson: 0.29, limitMPa: 655, ultimateMPa: 1020, note: 'Normalized' },
    { id: 'stainless-304', name: 'Stainless steel 304', youngGPa: 193, poisson: 0.29, limitMPa: 205, ultimateMPa: 515 },
    { id: 'stainless-316', name: 'Stainless steel 316', youngGPa: 193, poisson: 0.27, limitMPa: 205, ultimateMPa: 515 },
    { id: 'aluminium-6061', name: 'Aluminium 6061-T6', youngGPa: 69, poisson: 0.33, limitMPa: 240, ultimateMPa: 290, note: 'About 40% weaker next to a weld' },
    { id: 'aluminium-7075', name: 'Aluminium 7075-T6', youngGPa: 72, poisson: 0.33, limitMPa: 460, ultimateMPa: 530, note: 'Do not weld' },
    { id: 'aluminium-5052', name: 'Aluminium 5052-H32', youngGPa: 70, poisson: 0.33, limitMPa: 160, ultimateMPa: 215 },
    { id: 'titanium-2', name: 'Titanium Grade 2', youngGPa: 103, poisson: 0.34, limitMPa: 275, ultimateMPa: 345 },
    { id: 'titanium-5', name: 'Titanium Ti-6Al-4V', youngGPa: 114, poisson: 0.34, limitMPa: 828, ultimateMPa: 895 },
    { id: 'magnesium-az31', name: 'Magnesium AZ31B', youngGPa: 45, poisson: 0.35, limitMPa: 150, ultimateMPa: 230 },
    { id: 'brass', name: 'Brass', youngGPa: 97, poisson: 0.34, limitMPa: 125, ultimateMPa: 340, note: 'Annealed' },
    { id: 'cast-iron', name: 'Grey cast iron', youngGPa: 110, poisson: 0.26, limitMPa: 200, crushMPa: 750, brittle: true },
    { id: 'abs', name: 'ABS plastic', youngGPa: 2.2, poisson: 0.37, limitMPa: 40, ultimateMPa: 43, note: 'Solid. A print is weaker between its layers' },
    { id: 'pla', name: 'PLA plastic', youngGPa: 3.3, poisson: 0.36, limitMPa: 50, ultimateMPa: 55, note: 'Solid. A print is weaker between its layers' },
    { id: 'petg', name: 'PETG plastic', youngGPa: 2, poisson: 0.38, limitMPa: 45, ultimateMPa: 50, note: 'Solid. A print is weaker between its layers' },
    { id: 'nylon', name: 'Nylon', youngGPa: 2, poisson: 0.4, limitMPa: 50, ultimateMPa: 60 },
    { id: 'acetal', name: 'Acetal', youngGPa: 2.8, poisson: 0.35, limitMPa: 62, ultimateMPa: 67 },
    { id: 'polycarbonate', name: 'Polycarbonate', youngGPa: 2.3, poisson: 0.37, limitMPa: 60, ultimateMPa: 65 },
    { id: 'acrylic', name: 'Acrylic', youngGPa: 3.1, poisson: 0.37, limitMPa: 60, crushMPa: 110, brittle: true },
    {
        id: 'carbon',
        name: 'Carbon fibre laminate',
        youngGPa: 50,
        poisson: 0.3,
        limitMPa: 300,
        crushMPa: 250,
        brittle: true,
        note: 'Layers in every direction, loaded along the sheet',
    },
    { id: 'oak', name: 'Oak wood', youngGPa: 11, poisson: 0.35, limitMPa: 40, crushMPa: 40, brittle: true, note: 'Along the grain. Across it wood is about ten times weaker' },
    { id: 'plywood', name: 'Plywood', youngGPa: 8, poisson: 0.3, limitMPa: 30, crushMPa: 25, brittle: true },
    { id: 'rubber', name: 'Rubber', youngGPa: 0.005, poisson: 0.48, limitMPa: 7, note: 'Only right while it stretches a little' },
    { id: 'glass', name: 'Glass', youngGPa: 70, poisson: 0.22, limitMPa: 30, crushMPa: 1000, brittle: true, note: 'Not tempered' },
    { id: 'concrete', name: 'Concrete', youngGPa: 31, poisson: 0.2, limitMPa: 2.5, crushMPa: 25, brittle: true, note: 'Without steel bars inside' },
] as const satisfies readonly Grade[];

export type GradeId = (typeof list)[number]['id'];

export const grades: readonly (Grade & { id: GradeId })[] = list;

export const GradeIdZod = z.enum(list.map((grade) => grade.id) as [GradeId, ...GradeId[]]);

/** The grade that a preset of the design stands for. */
export const presetGrades: Record<MaterialPresetId, GradeId> = {
    steel: 'steel-s235',
    stainless: 'stainless-304',
    aluminium: 'aluminium-6061',
    titanium: 'titanium-2',
    brass: 'brass',
    abs: 'abs',
    pla: 'pla',
    nylon: 'nylon',
    carbon: 'carbon',
    oak: 'oak',
    rubber: 'rubber',
    glass: 'glass',
    concrete: 'concrete',
};

export function gradeOf(id: string): (Grade & { id: GradeId }) | undefined {

    return grades.find((grade) => grade.id === id);
}
