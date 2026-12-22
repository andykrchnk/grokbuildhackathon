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

const aluminium = 'alumin(?!i[sz]ed)|hlin[ií]k|\\balu\\b';

const cast = 'cast|guss|(?<!z)liat|odlev|(?<!s)lit[ií]';

/** Either word before the other. */
const both = (one: string, other: string) => new RegExp('(' + one + ').*(' + other + ')|(' + other + ').*(' + one + ')');

// Designs name materials freely and in several languages. The first match wins, so exact grades come first.
// A stronger relative gets the weaker grade. A weaker one gets none, so that somebody picks a grade for it.
const names: [RegExp, GradeId | undefined][] = [
    // Mostly air, or a thin skin of the named material on something else.
    [/foam|\bpena\b|penov|pěn|schaum|honeycomb|aerated|p[oó]robet[oó]n|porenbeton|\bwool\b|\bmesh\b|\bfoil|f[oó]lia\b|folie/, undefined],
    [/veneer|dyh|furnier|\bmdf\b|\bdtd\b|\bosb\b|chipboard|dibond|alucobond|\bstained\b|moren|\blook\b|imitation|imit[aá]c|decor\b|dekor/, undefined],
    [both('oak|\\bdub|wood|walnut|orech|beech|\\bbuk|eiche|holz|drev', 'lamin'), undefined],
    [/concrete|bet[oó]n|\bcement(?!ed)/, 'concrete'],
    // Plastics can be named after the colour or the look of a metal. What a print is filled with, or how full it is, makes it weaker.
    [both('\\b(pla|petg|abs)\\b', 'fill'), undefined],
    [/\b(iron|bronze|copper|brass|metal|wood|cork|stone|marble)[ -]?pla\b/, undefined],
    [/\babs\b|\basa\b|acrylonitril/, 'abs'],
    [/petg/, 'petg'],
    [/\bpla\b/, 'pla'],
    [/nylon|polyamid|\bpa ?(6|11|12|66)\b/, 'nylon'],
    [/acetal|delrin|\bpom\b/, 'acetal'],
    [/polycarb|polykarb|lexan/, 'polycarbonate'],
    [/acryl|akryl|plexi|pmma/, 'acrylic'],
    [/\btp[ue]\b/, 'rubber'],
    [/filament|\bpeek\b|\bpei\b|\bpps\b|ultem/, undefined],
    [/cfrp|(carbon|kohle).*(reinforced|composite|verstärkt)/, 'carbon'],
    [/plast|polymer|polyprop|polyeth|\bpp\b|\bpe\b|hdpe|\bpvc\b|ptfe|teflon|vinyl/, undefined],
    [/bronz|brass|mosadz|mosaz|messing/, 'brass'],
    [/copper|meď|měď|kupfer/, undefined],
    // Aluminium that is soft: heated and left to cool, pure, cast, or of a softer mix. Profiles are nearly always one of those.
    [/\b[2-7]\d{3}[a-z]?[ -]?(o|f|t0|t4|h111)\b/, undefined],
    [both('[235-7]\\d{3}|' + aluminium, 'annealed|žíhan|geglüht'), undefined],
    [both(aluminium, 'pure|čist|cist|rein|\\b99|marine|extru|profil|slot|composite|\\ba3[568]0|\\ba356|\\badc|' + cast), undefined],
    [/reinalu|\balu.?(druck)?guss|\bal ?(si|mn|99)|\balmg(?!si ?1)/, undefined],
    [/\b(1050|1060|1070|1080|1100|1145|1200|1235|1350|3003|3004|3103|3104|3105|5005|5049|5083|5251|6005|6060|6063|6101|6106|6463|8011)[a-z]?\b/, undefined],
    [/7075.?t7/, 'aluminium-6061'],
    [/7075/, 'aluminium-7075'],
    [/5052|5754/, 'aluminium-5052'],
    [/6061|6082/, 'aluminium-6061'],
    [/\bs185\b|\bdc0[1-7]\b|sinter|\b409\b/, undefined],
    [/\bs(355|420|460|690|700|960)|hardox|(spring|tool) steel|chromoly|\b4130\b|(4140|42crmo).*(annealed|žíhan|geglüht)|annealed.*4140/, 'steel-s355'],
    [/4140|42crmo/, 'steel-4140'],
    [/\b316|1\.4401|1\.4404|marine.*(steel|stainless)/, 'stainless-316'],
    [/tit[aá]n.*(nitrid|oxid|carbid|\b(grade|gr\.?) ?1\b)|\bgrade 1 titan/, undefined],
    [/ti.?6al|3\.7165|tit[aá]n.*\b(grade|gr\.?) ?(5|23)\b|\bgrade (5|23) titan/, 'titanium-5'],
    [new RegExp('az91|' + both('magnes|hor[cč][ií]k|hořčík', cast + '|\\baz31b?[ -]?o\\b').source), undefined],
    [/az31|magnes|hor[cč][ií]k|hořčík/, 'magnesium-az31'],
    [/stainless|inox|nerez|edelstahl|duplex/, 'stainless-304'],
    [new RegExp(aluminium), 'aluminium-6061'],
    [/steel|oceľ|ocel|stahl/, 'steel-s235'],
    [/tit[aá]n/, 'titanium-2'],
    [/(soft|pure|pig|wrought) iron|schmiedeeisen|gjl.?1|\bgg.?1/, undefined],
    [/\biron(?!wood)|(?<!z)liatin|(?<!s)litin|železo|eisen/, 'cast-iron'],
    [/rubber(?!wood)|\bguma|gummi|silicone|silikón|silikon|elastomer|neoprene|epdm/, 'rubber'],
    [/carbon|karbón|karbon|uhlík|kohlefaser/, 'carbon'],
    [/plywood|preglejk|překližk|sperrholz/, 'plywood'],
    [/\bpine\b|borovic|spruce|smrek|\bfir\b|cedar|poplar|topoľ|balsa/, undefined],
    [/\boak|\bdub|eiche|birch|breza|beech|\bbuk|walnut|orech|maple|javor|\bash\b/, 'oak'],
    [/fib(er|re) ?glass|glass.?fib|sklolamin/, undefined],
    [/\bglass|sklo|\bglas\b/, 'glass'],
];

export function gradeOf(id: string): (Grade & { id: GradeId }) | undefined {

    return grades.find((grade) => grade.id === id);
}

/** The grade behind the free-text material name of a part, or nothing when the name says too little. */
export function gradeFor(material: string): (Grade & { id: GradeId }) | undefined {

    const name = material.toLowerCase();

    const grade = names.find(([pattern]) => pattern.test(name))?.[1];

    return grade && gradeOf(grade);
}
