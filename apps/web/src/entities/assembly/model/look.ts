import type { Finish, Material } from '@repo/types';

/** What a material is made of, as far as light is concerned. */
export type Substance = 'metal' | 'plastic' | 'rubber' | 'wood' | 'carbon' | 'glass' | 'mineral' | 'ceramic' | 'fabric' | 'foam';

/** The relief and tint drawn on a surface, in real millimetres. */
export type Pattern = 'plain' | 'grit' | 'brushed' | 'machined' | 'cast' | 'pebble' | 'knurled' | 'layers' | 'grain' | 'weave' | 'mineral';

/** Everything a renderer needs to draw a material. */
export interface Look {
    substance: Substance;
    finish: Finish;
    color: string;
    pattern: Pattern;
    /** Relief depth relative to the pattern's own. */
    relief: number;
    metalness: number;
    roughness: number;
    /** How much brushing or cutting marks stretch the highlights across them. */
    anisotropy: number;
    clearcoat: number;
    clearcoatRoughness: number;
    opacity: number;
}

interface Kind {
    substance: Substance;
    color: string;
    finish: Finish;
}

// First match wins, so "carbon steel", "polycarbonate" and "silver PLA" come before
// carbon and silver. Names are free text: the common trade names, plus Slovak, Czech and
// German words because the agent answers in the user's language.
const kinds: [RegExp, Kind][] = [
    [/(carbon|glass|fib(re|er))[ -]*(filled|reinforced)|\b(pa ?(6|11|12|66)?|pla|petg?)[ -]?(cf|gf)\b/, { substance: 'plastic', color: '#36383d', finish: 'textured' }],
    [/acrylonitril|\babs\b/, { substance: 'plastic', color: '#e6e1d6', finish: 'satin' }],
    [/\bpla\b|petg|\basa\b/, { substance: 'plastic', color: '#f1f1ec', finish: 'layered' }],
    [/acryl|plexi|\bpmma\b|perspex|polycarbonat|\bpc\b|lexan/, { substance: 'glass', color: '#dcebf0', finish: 'clear' }],
    [/chrome|chrom\b|nickel|nikel/, { substance: 'metal', color: '#d3d6da', finish: 'polished' }],
    [/stainless|inox|nerez|edelstahl|\b(304|316)l?\b/, { substance: 'metal', color: '#b9bfc5', finish: 'brushed' }],
    [/galvani[sz]|zinc\b|pozink|zinok/, { substance: 'metal', color: '#aab1b8', finish: 'satin' }],
    [/black oxide|blued|gunmetal|burnished/, { substance: 'metal', color: '#34373c', finish: 'satin' }],
    [/cast iron|\biron\b|liatina|litina|gusseisen|zelez/, { substance: 'metal', color: '#5b5e63', finish: 'cast' }],
    [/steel|\bhss\b|\bocel|stahl|\bs[23]\d5\b|4140|1045/, { substance: 'metal', color: '#8c939b', finish: 'satin' }],
    [/alumini?um|\balu\b|hlinik|dural|\b(6061|7075|2024|5052)\b/, { substance: 'metal', color: '#cdd2d8', finish: 'machined' }],
    [/titan/, { substance: 'metal', color: '#9c968f', finish: 'satin' }],
    [/magnesium|horcik|zamak/, { substance: 'metal', color: '#a7abb0', finish: 'cast' }],
    [/brass|mosadz|mosaz|messing/, { substance: 'metal', color: '#c9a24b', finish: 'satin' }],
    [/bronze|bronz/, { substance: 'metal', color: '#a9793f', finish: 'satin' }],
    [/copper|\bmed\b|kupfer/, { substance: 'metal', color: '#c57b57', finish: 'satin' }],
    [/\bgold\b|zlato/, { substance: 'metal', color: '#d9b04c', finish: 'polished' }],
    [/silver|striebro|tungsten|carbide|\blead\b/, { substance: 'metal', color: '#b4b8bd', finish: 'satin' }],
    [/plywood|preglejk|preklizk|\bmdf\b|particle ?board/, { substance: 'wood', color: '#cfa978', finish: 'grain' }],
    [/walnut|mahogany|teak|orech/, { substance: 'wood', color: '#6d4a30', finish: 'grain' }],
    [/maple|birch|\bash\b|beech|\bpine\b|spruce|bamboo|balsa|javor|breza|buk\b|smrek|borovic/, { substance: 'wood', color: '#d0ab7a', finish: 'grain' }],
    [/wood|\boak\b|timber|drevo|\bdub\b|holz|eiche|\bcork\b|korok/, { substance: 'wood', color: '#a87b4f', finish: 'grain' }],
    [/fib(re|er) ?glass|glass ?fib|\bgfrp|\bfr-?4\b|sklolamin/, { substance: 'carbon', color: '#c6c8b4', finish: 'woven' }],
    [/carbon|\bcfrp|karbon|uhlik/, { substance: 'carbon', color: '#2c2e33', finish: 'woven' }],
    [/kevlar|aramid/, { substance: 'carbon', color: '#c2a13c', finish: 'woven' }],
    [/glass|\bsklo|\bglas\b|crystal/, { substance: 'glass', color: '#a8cdd6', finish: 'clear' }],
    [/cardboard|paper|karton/, { substance: 'fabric', color: '#b8946a', finish: 'matte' }],
    [/foam|\bpena\b|pena\b|schaum|sponge|styro|\be(va|ps|pp)\b/, { substance: 'foam', color: '#4a4d53', finish: 'matte' }],
    [
        /rubber|silicon|\btp[ue]\b|\bepdm\b|\bnbr\b|neopren|latex|elastomer|viton|polyurethan|\bgum[ay]?\b|gummi|\bt[iy]re?\b/,
        { substance: 'rubber', color: '#27282c', finish: 'matte' },
    ],
    [/concrete|cement|beton/, { substance: 'mineral', color: '#9b9a95', finish: 'cast' }],
    [/granit|marble|stone|slate|quartz|kamen|mramor/, { substance: 'mineral', color: '#7d7f82', finish: 'polished' }],
    [/ceramic|porcelain|alumina|zirconia|keramik|\btile\b/, { substance: 'ceramic', color: '#eceae4', finish: 'gloss' }],
    [/leather|\bkoza\b|leder/, { substance: 'fabric', color: '#5d4030', finish: 'textured' }],
    [/fabric|textile|cotton|nylon web|canvas|cordura|felt|latka|polyester/, { substance: 'fabric', color: '#5a606a', finish: 'woven' }],
    [/3d.?print|\bfdm\b/, { substance: 'plastic', color: '#f1f1ec', finish: 'layered' }],
    [/nylon|polyamid|\bpa ?(6|11|12|66)\b/, { substance: 'plastic', color: '#e9e4d8', finish: 'matte' }],
    [/delrin|acetal|\bpom\b|ptfe|teflon|uhmw|hdpe|\bpp\b|polyprop|polyeth/, { substance: 'plastic', color: '#eceae6', finish: 'satin' }],
    [/peek|ultem|bakelit|phenol/, { substance: 'plastic', color: '#b39a72', finish: 'satin' }],
    [/resin|epoxy|zivic/, { substance: 'plastic', color: '#c9c3b4', finish: 'gloss' }],
];

// Finishes spelled out in the name itself, as in "Powder coated steel".
const named: [RegExp, Finish][] = [
    [/anodi[sz]|elox/, 'anodized'],
    [/paint|powder|enamel|lacquer|lakovan|coated/, 'painted'],
    [/knurl/, 'knurled'],
    [/polish|mirror|lesten/, 'polished'],
    [/brush|hairline|kartacovan/, 'brushed'],
    [/machined|milled|turned|\bcnc\b|billet/, 'machined'],
    [/\bcast\b|forged|\bliat/, 'cast'],
    [/print|\bfdm\b/, 'layered'],
    [/transparent|\bclear\b|priehladn/, 'clear'],
    [/textured|grained/, 'textured'],
    [/frosted|satin/, 'satin'],
    [/\bmatt?e?\b/, 'matte'],
    [/gloss/, 'gloss'],
];

/** What the finishes are called in the interface. */
export const finishNames: Record<Finish, string> = {
    polished: 'Polished',
    brushed: 'Brushed',
    machined: 'Machined',
    satin: 'Satin',
    matte: 'Matte',
    gloss: 'Gloss',
    cast: 'Cast',
    anodized: 'Anodized',
    painted: 'Painted',
    textured: 'Textured',
    knurled: 'Knurled',
    layered: 'Print layers',
    grain: 'Wood grain',
    woven: 'Woven',
    clear: 'Clear',
};

/** Parts without a known material alternate, so neighbours stay apart. */
const neutral = ['#bac6d5', '#6f8fc9', '#697888', '#c0925a'];

/** Finishes worth offering per substance, most typical first. */
const choices: Record<Substance, Finish[]> = {
    metal: ['satin', 'brushed', 'machined', 'polished', 'cast', 'matte', 'anodized', 'painted', 'textured', 'knurled'],
    plastic: ['satin', 'gloss', 'matte', 'textured', 'layered', 'clear', 'painted', 'knurled'],
    rubber: ['matte', 'satin', 'textured', 'knurled', 'layered'],
    wood: ['grain', 'gloss', 'matte', 'painted'],
    carbon: ['woven', 'matte', 'satin', 'painted'],
    glass: ['clear', 'satin', 'painted'],
    mineral: ['cast', 'satin', 'polished', 'painted'],
    ceramic: ['gloss', 'matte', 'textured', 'painted'],
    fabric: ['woven', 'textured', 'matte'],
    foam: ['matte', 'textured'],
};

type Surface = Partial<Pick<Look, 'pattern' | 'relief' | 'metalness' | 'roughness' | 'anisotropy' | 'clearcoat' | 'clearcoatRoughness' | 'opacity'>>;

const coat = { clearcoat: 1, clearcoatRoughness: 0.08 };

/** Resin over a weave is thick and slightly wavy, so it mirrors softly. */
const lacquer = { clearcoat: 1, clearcoatRoughness: 0.28 };

/** Finishes that hide what is underneath look the same on everything. */
const shared: Record<Finish, Surface> = {
    polished: { roughness: 0.1 },
    brushed: { pattern: 'brushed', roughness: 0.4, anisotropy: 0.5 },
    machined: { pattern: 'machined', roughness: 0.42, anisotropy: 0.3 },
    satin: { pattern: 'grit', relief: 0.5, roughness: 0.4 },
    matte: { pattern: 'grit', roughness: 0.78 },
    gloss: { roughness: 0.16 },
    cast: { pattern: 'cast', roughness: 0.7 },
    anodized: { pattern: 'grit', relief: 0.8, roughness: 0.38 },
    painted: { metalness: 0, pattern: 'grit', relief: 0.35, roughness: 0.5, clearcoat: 0.55, clearcoatRoughness: 0.2 },
    textured: { pattern: 'pebble', roughness: 0.62 },
    knurled: { pattern: 'knurled', roughness: 0.4 },
    layered: { pattern: 'layers', roughness: 0.48 },
    grain: { metalness: 0, pattern: 'grain', roughness: 0.62 },
    woven: { metalness: 0, pattern: 'weave', roughness: 0.5 },
    clear: { roughness: 0.05, opacity: 0.12 },
};

/** Where a substance keeps its own character under a finish. */
const special: Partial<Record<Substance, Partial<Record<Finish, Surface>>>> = {
    metal: {
        brushed: { roughness: 0.27, anisotropy: 0.6 },
        machined: { roughness: 0.27, anisotropy: 0.35 },
        // A satin finish on metal is a very fine brushing.
        satin: { pattern: 'brushed', relief: 0.4, roughness: 0.3, anisotropy: 0.4 },
        matte: { roughness: 0.52 },
        gloss: { roughness: 0.18, ...coat },
        cast: { roughness: 0.55 },
        knurled: { roughness: 0.27 },
        textured: { metalness: 0, roughness: 0.6 },
        clear: { roughness: 0.2, opacity: 1, ...coat },
    },
    wood: {
        polished: { pattern: 'grain', roughness: 0.45, ...coat },
        gloss: { pattern: 'grain', roughness: 0.45, ...coat },
        satin: { pattern: 'grain', roughness: 0.48 },
        matte: { pattern: 'grain', roughness: 0.85 },
        brushed: { pattern: 'grain', roughness: 0.6, anisotropy: 0, relief: 1.6 },
        machined: { pattern: 'grain', roughness: 0.62, anisotropy: 0 },
        cast: { pattern: 'grain' },
        anodized: { pattern: 'grain' },
        clear: { pattern: 'grain', roughness: 0.45, opacity: 1, ...coat },
    },
    carbon: {
        woven: { metalness: 0.35, roughness: 0.38, ...lacquer },
        polished: { pattern: 'weave', metalness: 0.35, roughness: 0.38, ...lacquer },
        gloss: { pattern: 'weave', metalness: 0.35, roughness: 0.38, ...lacquer },
        satin: { pattern: 'weave', metalness: 0.35, roughness: 0.42, clearcoat: 0.7, clearcoatRoughness: 0.35 },
        matte: { pattern: 'weave', metalness: 0.2, roughness: 0.6 },
        clear: { pattern: 'weave', roughness: 0.42, opacity: 1, ...lacquer },
    },
    glass: {
        polished: { roughness: 0.05, opacity: 0.12 },
        gloss: { roughness: 0.05, opacity: 0.12 },
        satin: { roughness: 0.55, opacity: 0.6 },
        matte: { roughness: 0.75, opacity: 0.72 },
    },
    plastic: { clear: { opacity: 0.3 } },
    rubber: { matte: { roughness: 0.88, relief: 0.7 }, satin: { roughness: 0.58 } },
    mineral: {
        cast: { pattern: 'mineral', roughness: 0.92 },
        matte: { pattern: 'mineral', roughness: 0.85 },
        satin: { pattern: 'mineral', roughness: 0.55, relief: 0.4 },
        polished: { pattern: 'mineral', roughness: 0.14, relief: 0 },
        gloss: { pattern: 'mineral', roughness: 0.14, relief: 0 },
    },
    ceramic: { gloss: { roughness: 0.3, ...coat }, polished: { roughness: 0.3, ...coat } },
    fabric: { woven: { roughness: 0.92, relief: 1.4 } },
    foam: { matte: { pattern: 'cast', roughness: 1, relief: 0.8 } },
};

function plain(name: string) {

    return name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/**
 * The look of a material: its own finish and color where given, otherwise what its name
 * suggests. `index` only separates neighbours whose material says nothing.
 */
export function describeLook({ name, color, finish }: Pick<Material, 'name' | 'color' | 'finish'>, index = 0): Look {

    const text = plain(name);

    const kind = kinds.find(([pattern]) => pattern.test(text))?.[1] ?? { substance: 'plastic' as const, color: neutral[index % neutral.length], finish: 'satin' as const };

    const chosen = finish ?? named.find(([pattern]) => pattern.test(text))?.[1] ?? kind.finish;

    const base: Look = {
        substance: kind.substance,
        finish: chosen,
        color: (color ?? kind.color).toLowerCase(),
        pattern: 'plain',
        relief: 1,
        metalness: kind.substance === 'metal' ? 1 : 0,
        roughness: 0.4,
        anisotropy: 0,
        clearcoat: 0,
        clearcoatRoughness: 0,
        opacity: 1,
    };

    return { ...base, ...shared[chosen], ...special[kind.substance]?.[chosen] };
}

/** The finishes to offer for a look, always including its current one. */
export function finishChoices({ substance, finish }: Look): Finish[] {

    const offered = choices[substance];

    return offered.includes(finish) ? offered : [finish, ...offered];
}

/** The approximate parts drawn before the real CAD exists: quiet clay, one tone per part. */
export function sketchLook(index: number): Look {

    return { ...describeLook({ name: 'Sketch', finish: 'matte' }, index), pattern: 'plain', roughness: 0.9 };
}
