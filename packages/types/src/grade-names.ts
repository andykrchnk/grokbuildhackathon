import { type Grade, type GradeId, gradeOf } from './strength.ts';

/** The words that may stand in the name of one kind of material, as `prepare` writes them. Each string is a pattern of whole words. */
interface Kind {
    /** What the material is called, and the grade it gets by that alone. */
    called: { by: string; grade: GradeId };
    /** Names of exact grades, enough without anything else. A stronger relative gets the weaker grade. */
    exact?: [string, GradeId][];
    /** Grades that are clear only beside the name of the material. "Grade 5" can be titanium or a steel bolt. */
    beside?: [string, GradeId][];
    /** Words that change nothing about the strength of this kind. For another kind they may. */
    fine?: string;
    /** Words that are fine for the other kinds, but make this one weaker unless its exact grade is named. */
    weaker?: string;
}

/** Materials that others are coated with, or named after for their colour. */
const looks =
    'stainless( steel)?|steel|aluminium|aluminum|titanium|brass|bronze|copper|gold|silver|chrome|nickel|zinc|tin|iron|carbon( fib(re|er))?|concrete|oak|walnut|marble|stone|slate|glass|rubber';

const colors =
    'gr[ea]y|gr[ea]yish|black|white|blue|red|green|yellow|orange|brown|beige|silver|golden|cream|ivory|natural|natur|clear|transparent|translucent|' +
    'cern\\w{1,2}|ciern[yae]|nacierno|bil[yae]|biel[yae]|siv[yae]|sed[yae]|strieborn[yae]|stribrn[yae]|cerven[yae]|modr[yae]|zelen[yae]|zlt[yae]|zlut[yae]|oranzov[yae]|hned[yae]|priehladn[yae]|cir[yae]|' +
    'schwarz(e[rs]?)?|weiss(e[rs]?)?|grau(e[rs]?)?|rot(e[rs]?)?|blau(e[rs]?)?|grun(e[rs]?)?|gelb(e[rs]?)?|silber(ne[rs]?)?|klar(e[rs]?)?|transparente?[rs]?';

const finishes =
    'brushed|polished|matte?|satin|gloss|glossy|semi gloss|shiny|rough|smooth|textured|patterned|knurled|sand ?blasted|bead blasted|glass bead blasted|blasted|sanded|ground|finish(ed)?|surface|' +
    'painted|coated|lacquered|varnished|anodi[sz]ed|hard anodi[sz]ed|galvani[sz]ed|hot dip|galvanneal(ed)?|plated|chromed|passivated|blackened|black oxide|dyed|blued|oxidi[sz]ed|oiled|waxed|sealed|primed|bare|raw|unpainted|uncoated|' +
    'lakovan[yae]|lak|praskovo lakovan[yae]|natret[yae]|natren[yae]|lesten[yae]|brusen[yae]|kartacovan[yae]|matn[yae]|leskl[yae]|elox\\w{0,5}|pozinkovan[yae]|zinkovan[yae]|ziarovo|zarove|chromovan[yae]|piskovan[yae]|pieskovan[yae]|' +
    'lackierte?[rs]?|geburstete?[rsn]?|polierte?[rs]?|matte[rs]?|glanzend|verzinkte?[rs]?|feuerverzinkte?[rs]?|eloxierte?[rs]?|pulverbeschichtete?[rs]?|verchromte?[rs]?|geschliffene?[rs]?|gestrahlte?[rs]?|geolte?[rs]?';

const shapes =
    'sheets?|plates?|bars?|rods?|tubes?|tubing|pipes?|strips?|blocks?|billet|discs?|disks?|rings?|panels?|slabs?|beams?|sections?|stock|flat|round|square|solid|profiles?|thick|thin|walled|slotted|perforated|drilled|bent|folded|curved|filleted|with (\\d+ )?(holes|fillets)|' +
    'parts?|pieces?|components?|body|frames?|housing|cover|lid|base|arms?|legs?|foot|feet|brackets?|mounts?|shafts?|axles?|wheels?|gears?|hubs?|spokes?|pins?|bolts?|screws?|nuts?|washers?|plug|hinges?|levers?|links?|bushings?|bearings?|gussets?|ribs?|handles?|knobs?|' +
    'plech\\w{0,2}|trubk[ay]|rurk[ay]|rura|tyc|tyce|dosk[ay]|desk[ay]|platn[ay]|hranol|pas|kruh|diel|dielec|dil|profil|jokel|jekl|ram|hriadel|hridel|puzdro|koleso|kolo|konstrukcia|konstrukce|matt?e|blok|sedack[ay]|o hrubke|hrubka|tloustka|priemer|prumer|s otvormi|s otvory|' +
    'blech|rohr|vierkantrohr|platte|stange|stab|rahmen|welle|scheibe|matte|brett|speichen|teile?|mit bohrungen';

const making =
    'machined|cnc|milled|turned|laser ?cut|waterjet cut|cut|formed|stamped|pressed|welded|fabricated|prefabricated|precast|standard|generic|typical|common|ordinary|plain|normal|basic|general purpose|high quality|quality|premium|industrial|recycled|recyklovan[yae]|new|' +
    'of|made|from|the|z|zo|ze|aus|von|material|rohs|topology optimi[sz]ed|structural|rigid|hard|strong|tough|durable|heavy duty|' +
    'frezovan[yae]|sustruzen[yae]|zvaran[yae]|svarovan[yae]|rezan[yae]|gefraste?[rs]?|geschweisste?[rs]?|gedrehte?[rs]?|recycelte?[rs]?';

const anywhere = [finishes, colors, shapes, making].join('|');

const printed = '3d( |-)?(print(ed)?|gedruckte?[rs]?|druck|tlacen[yae]|tlac|tisk|tisten[yae]|tlaciarne|tiskarny)|fdm|sls|print(ed)?|filament';

const plastic = printed + '|plastics?|polymer|plast|plastov[yae]|kunststoff|thermoplastic|injection mou?lded|mou?lded|bambu lab|prusament|(full |solid )?infill|(plna )?vypln';

/** Fibres make a plastic stiffer and stronger. */
const fibres = '(with )?(\\d\\d ?%? ?)?(glass|carbon|kevlar|aramid)( fib(er|re)s?)?( (filled|reinforced|filling))?|(gf|cf) ?\\d*';

const metal = 'metal|alloy|hollow|dut[yae]|kov|kovov[yae]|metall|hot rolled|cold rolled|rolled|cold drawn|drawn|forged|valcovan[yae]|tahan[yae]|kovan[yae]|precision';

const steelWords =
    metal +
    '|mild|low carbon|medium carbon|med carbon|high carbon|carbon|low alloy|high strength|high tensile|hardened|case hardened|through hardened|quenched and tempered|quenched|tempered|prehard(ened)?|zuslachten[yae]|normali[sz]ed|heat treated|nitrided|carburi[sz]ed|stress relieved|weathering|corten|' +
    'construction|konstruk?cn[yaei]|kalen[yae]|cementovan[yae]|nitridovan[yae]|uhlikov[yae]|gehartete?[rs]?|vergutete?[rs]?|cast|angle|channel|wire|sheet metal|gauge|springs?|tools?|key|pruzinov[yae]|nastrojov[yae]';

/** What people write before the number of an aluminium. */
const al = '(en )?(aa |aw |al )*(aa|aw|al)?';

const kinds: Kind[] = [
    {
        called: { by: 'steel|ocel(ov[yae]|e|i)?|stahl|baustahl|vergutungsstahl|betonstahl|stahlguss|betonarska ocel', grade: 'steel-s235' },
        exact: [
            [
                's ?355( ?(jr|j0|j2|k2|n|m|mc)\\w{0,2})?|st ?52( 3)?|1 0577|s ?(420|460|550|690|700|890|960|1100)( ?\\w{1,2})?|hardox( \\d{3})?|(aisi |sae )?4130|chromoly(?! 4140)|a514|11 523|annealed (aisi |sae )?(4140|42crmo4?)|(aisi |sae )?(4140|42crmo4?) annealed',
                'steel-s355',
            ],
            ['(spring|tool) steel|federstahl|werkzeugstahl|(pruzinova|nastrojova) ocel', 'steel-s355'],
            ['(chromoly )?(aisi |sae )?4140(ph)?|42 ?crmo ?4?|1 7225', 'steel-4140'],
            [
                's ?235( ?(jr|j0|j2|jrg2|jrh)\\w{0,2})?|s ?275( ?(jr|j0|j2|jrh)\\w{0,2})?|st ?37( [23])?|1 0038|(astm )?(a36|a53|a500|a572|a992)( grade ([bcd]|\\d\\d))?|q235\\w?|ss400|(aisi |sae )?(1018|1020|1040|1045)|11 (373|375)',
                'steel-s235',
            ],
        ],
        beside: [
            ['c(35|45)\\w?', 'steel-s235'],
            ['(grade |class )?(4 6|4 8|5 6|5 8|8 8|10 9|12 9)', 'steel-s235'],
        ],
        fine: steelWords + '|qt|n|en 10025( 2)?',
    },
    {
        called: {
            by: 'stainless( steel)?|inox|nerez(u|ov[yae])?( ocel(ov[yae]|e|i)?)?|(nehrdzavejuca|nerezavejuca|nerezavejici|korozivzdorna|koroziodolna|antikorova|antikoro) ocel|(rostfreier|nichtrostender) stahl|edelstahl',
            grade: 'stainless-304',
        },
        exact: [
            ['(aisi |ss ?|sus ?)?316 ?(l|ti|ln)?|(en )?1 (4401|4404|4435|4571)|v4a|marine (grade )?stainless', 'stainless-316'],
            ['(aisi |ss ?|sus ?)?304 ?(l|h|ln)?|(en )?1 (4301|4305|4307|4541)|v2a|18 (8|10)|17 240|duplex (stainless|steel)', 'stainless-304'],
        ],
        beside: [
            ['a4( [578]0)?', 'stainless-316'],
            ['a2( [578]0)?|303|321', 'stainless-304'],
        ],
        fine: metal + '|steel|ocel(ov[yae])?|stahl|surgical|annealed|austenitic|food grade|angle|channel|wire',
    },
    {
        called: { by: 'alumin(iu|u)m|alu|hlinik(ov[yae]|a|u)?|dural(ov[yae]|umin(ium)?)?', grade: 'aluminium-6061' },
        exact: [
            [al + '7075 ?t7\\d*', 'aluminium-6061'],
            [al + '7075( ?t6\\d*)?|3 4365', 'aluminium-7075'],
            [al + '(5052( ?h3[2468])?|5754 ?h3[46])', 'aluminium-5052'],
            [
                al + '(6061|6082)( ?t6\\d*)?( (alumin(iu|u)m )?(extrusion|extruded|profile))?|extruded (6061|6082)( ?t6\\d*)?|almgsi1|al mg si 1|3 2315|(aa |al )*2024 ?t[348]\\d*',
                'aluminium-6061',
            ],
        ],
        fine: metal + '|zliatina|slitina|legierung|aerospace|aircraft( grade)?|space|astm b(209|211|221|241|308)|per mil a 8625',
        weaker: 'profil[ye]?|profiles|jokel|jekl|vierkantrohr|tubes?|tubing|pipes?|sections?|hollow|rohr|trubk[ay]|rurk[ay]',
    },
    {
        called: { by: 'titan(ium|ov[yae]|u)?', grade: 'titanium-2' },
        exact: [['(ti ?)?6al ?4v( eli)?|tial6v4|ti ?64|3 71[67]5', 'titanium-5']],
        beside: [
            ['(grade|grad|gr|trieda|trida) ?(5|23)', 'titanium-5'],
            ['(grade|grad|gr|trieda|trida) ?(2|3|4|7|12)|commercially pure|cp', 'titanium-2'],
        ],
        fine: metal + '|zliatina|slitina|legierung|aerospace|medical( grade)?|annealed',
    },
    { called: { by: 'magnesium|horcik(ov[yae])?', grade: 'magnesium-az31' }, exact: [['az31b?( ?h24)?', 'magnesium-az31']], fine: metal + '|zliatina|slitina|legierung' },
    {
        called: { by: 'brass|bronze?|bronz(ov[yae]|a)?|messing|mosadz(n[yae])?|mosaz(n[yae])?', grade: 'brass' },
        exact: [
            [
                'cuzn[34]\\d(pb\\d)?|ms ?[56]\\d|cz1(08|21)|(aluminium|aluminum|phosphor|naval|silicon|manganese|cartridge|free cutting|yellow) (brass|bronze)|c(260|360|464|510|954)',
                'brass',
            ],
        ],
        fine: metal + '|annealed|antique|aged|wire',
        weaker: 'red|cerven[yae]|rot(e[rs]?)?',
    },
    {
        called: {
            by: '(cast |gr[ea]y |gr[ea]y cast |ductile |ductile cast |nodular |nodular cast )?iron|(siva |seda |tvarna |sedive )?(liatin|litin)(a|ov[yae]|y)|zelez(o|n[yae])|gusseisen|grauguss|spharoguss',
            grade: 'cast-iron',
        },
        exact: [['(en )?gjl (2[0-9]0|3[0-9]0)|(en )?gjs \\d{3}( \\d+)?|gg ?(2[05]|3[05])|ggg ?\\d\\d', 'cast-iron']],
        fine: 'metal|cast|iron',
    },
    { called: { by: 'abs|asa', grade: 'abs' }, exact: [['acr[yi]lonitrile? butadiene? styrene?', 'abs']], fine: plastic + '|' + fibres },
    { called: { by: 'pla|polylactic acid|polylactide', grade: 'pla' }, fine: plastic + '|' + fibres + '', weaker: 'tough|stone|matte?|matn[yae]|matte[rs]' },
    { called: { by: 'petg|pet g', grade: 'petg' }, fine: plastic + '|' + fibres },
    {
        called: { by: 'nylon|polyamide?|pa ?(6|11|12|66)( ?g)?|silon', grade: 'nylon' },
        fine: plastic + '|' + fibres + '|cast|6|11|12|66|mjf|sintered',
    },
    { called: { by: 'acetal|delrin|pom( [ch])?|polyoxymethylene?|polyacetal', grade: 'acetal' }, fine: plastic + '|(co|homo)polymer' },
    { called: { by: 'polycarbonate?|polykarbonat(ov[yae])?|lexan|makrolon|pc', grade: 'polycarbonate' }, fine: plastic + '|' + fibres },
    {
        called: { by: 'acrylic( glass)?|acrylglas|acryl|akryl(at)?(ov[yae])?|plexi(glass?|skl[oa])?|perspex|pmma|organicke sklo', grade: 'acrylic' },
        fine: plastic + '|cast|extruded|see through',
    },
    {
        called: {
            by: 'carbon( ?fib(er|re)s?)?|cfrp|cfk|karbon(ov[yae])?|carbonfaser|kohle(nstoff)?faser|uhlikov[yae] (vlakn[oa]|kompozit|trubka|doska|deska)|uhlikovych vlakien|kohlefaserverstarkter kunststoff|kohlefaserverbundwerkstoff',
            grade: 'carbon',
        },
        fine: 'composite|kompozit|laminate|laminat|epoxy|matrix|fib(re|er)|reinforced( (polymer|plastic|kunststoff))?|verstarkte?[rs]?|prepreg|woven|weave|twill|\\dk|filament wound|pultruded|resin|vlakn[oa]|quasi isotropic',
        weaker: 'blocks?|blok|recycled|recyklovan[yae]|recycelte?[rs]?',
    },
    {
        called: { by: 'plywood|preglejk(a|ov[yae])|preklizk(a|ov[yae])|sperrholz|multiplex|(oak|birch|beech|walnut|maple) ply', grade: 'plywood' },
        fine: 'marine( grade)?|birch|beech|oak|walnut|maple|poplar|spruce|pine|baltic|brezov[yae]|bukov[yae]|birke|wood|wooden|exterior|interior|veneered',
    },
    {
        called: {
            by: 'oak|dub(ov[yae])?|eichen?|beech|buk(ov[yae])?|buchen?|birch|brez(a|ov[yae])|briza|birke|walnut|orech(ov[yae])?|nussbaum|maple|javor(ov[yae])?|ahorn|ash|jasen(ov[yae])?|esche|hickory',
            grade: 'oak',
        },
        fine: 'wood|wooden|timber|lumber|hardwood|planks?|boards?|drev(o|en[yae])|holz|massiv|masiv|white oak|red oak|european|american|smoked|gerauchert|moren[yae]|fosna|skarovka',
    },
    {
        called: {
            by: 'rubber|gum(a|ov[yae]|en[yae])|gummi|kaucuk(ov[yae])?|kautschuk|pryz(ov[yae])?|silicone|silikon(ov[yae])?|neoprene?|epdm|nbr|tp[ue]|elastomer|thermoplastic polyurethane|vulkani[sz]\\w+',
            grade: 'rubber',
        },
        fine:
            printed +
            '|synthetic|vulcani[sz]ed|nitrile|butyl|natural|prirodn[yae]|soft|flexible|((shore )?a ?)?[3-9]\\d( ?a)?( shore( a)?)?|tread|tires?|tyres?|seals?|gaskets?|o rings?|pads?|mats?|grips?|bumpers?|bands?|belts?|sleeves?|podlozka|tesnenie|tesneni|food grade|plastic|polymer',
        weaker: 'recycled|recyklovan[yae]|recycelte?[rs]?',
    },
    {
        called: { by: 'glass|glas|skl[oa]|sklen(en)?[yae]|sicherheitsglas', grade: 'glass' },
        fine: 'tempered|toughened|safety|float|laminated|borosilicate|low iron|frosted|tinted|window|soda lime|kalen[yae]|bezpecnostn[yae]|tabulov[yae]|tvrden[yae]|annealed',
    },
    {
        called: { by: 'concrete|cement|beton(ov[yae])?|zelezobeton(ov[yae])?|stahlbeton', grade: 'concrete' },
        fine: '(steel |(glass )?fib(re|er) )?reinforced|arme|vystuzen[yae]|precast|cast|portland|c ?(2[5-9]|[3-9]\\d)( \\d\\d)?',
        weaker: 'recycled|recyklovan[yae]|recycelte?[rs]?',
    },
];

/** Something that only lies on the part, or that only gives it its color. The part itself has to be named beside it. */
const covering = new RegExp(
    [
        '\\b((hot dip|black|clear|epoxy|polyester|soft touch|titanium nitride|ti ?al ?n|dlc) )*(' +
            looks +
            '|powder|ptfe|teflon|epoxy|ceramic|plastic|vinyl|pvc|nylon|polymer|polyurethane|pu|enamel|foam|lacquer|oil|phosphate|cadmium|tialn|dlc|nitride|clear|zn) (coat(ed|ing)|lined|lining|wrapped|dipped)\\b',
        '\\b(stainless( steel)?|steel|aluminium|aluminum|titanium|brass|bronze|copper|gold|silver|chrome|nickel|zinc|tin|carbon( fib(re|er))?|powder|epoxy|enamel|lacquer|oil|phosphate|cadmium|clear|zn) (plat(ed|ing)|painted|paint|finish|look|tone)\\b',
        '\\b(oak|beech|birch|walnut|maple|ash|wood) (finish|look|tone)\\b',
        '\\b(' + looks + ') (colou?r(ed)?|gr[ea]y|blue|white|brown|black anodi[sz]ed|anodi[sz]ed|anodi[sz]ing|optik|design|imitation|effect|style)\\b',
        '\\b(coated|plated|painted|covered|finished|lined|wrapped) (with|in) (' +
            looks +
            '|ptfe|teflon|epoxy|ceramic|plastic|vinyl|enamel|powder|black|white|red|paint|lacquer)\\b',
        '\\bwith (a )?((zinc|powder|ptfe|epoxy|ceramic|rubber|nickel|chrome|polymer|protective|black|clear) )+(coating|coat|plating|paint|layer)\\b',
        '\\b(gummierte?[rs]?|glasperlgestrahlte?[rs]?|praskovo lakovan[yae]|poplastovan[yae]|s praskovym lakom|s praskovym lakem)\\b',
        '\\b(acrylic|epoxy|enamel|oil) (paint|lacquer|varnish)\\b|\\b(akrylova|epoxidova|bronzova|hlinikova) farba\\b|\\b(hlinikove|ocelove|titanove) sed[yae]\\b',
        '\\b(space|medium|light|dark|signal|traffic|matte?|stone|gun metal|steel) gr[ea]y\\b|\\bsoft touch( black)?\\b|\\bcarbon black\\b|\\bgunmetal\\b',
        '\\bral ?\\d{4}\\b',
    ].join('|'),
    'g',
);

/** Lengths, counts and full infill. Any other number may be a grade that nobody here knows. */
const measures =
    /\b(?!(?:1050|1060|1070|1080|1145|1235|1350|3003|3004|3103|3104|3105|5005|5049|5083|5251|6005|6060|6063|6101|6106|6463|8011|1006|1008|1010|201|409|430|356|380) ?x)\d+(\.\d+)?( ?x ?\d+(\.\d+)?)+( ?mm)?\b|\b\d+(\.\d+)? ?(mm|cm)\b|\b\d{1,3} ?(pcs?|pieces|ks|kus[yov]*|stk)\b|\b(priemer|prumer|durchmesser) \d+\b|\b100 ?%/g;

/** A square of a few centimetres is the end of a profile. */
const squares = /\b(\d\d) ?x ?\1\b(?! ?x)/g;

/** Words that German writes together with the name of the material. */
const joined =
    /(edelstahl|stahl|aluminium|alu|titan|magnesium|messing|bronze|glas|gummi|eichen|buchen|beton|carbon|kohlefaser|sperrholz)(blech|rohr|platte|profil|stange|stab|teil|rahmen|welle|scheibe|legierung|holz|matte|brett)\b/g;

/** No name of a material needs more, and a pasted text would only cost time. */
const LONGEST = 160;

const words = (patterns: string) => new RegExp('(?<![^ ,])(' + patterns + ')(?![^ ,])', 'g');

const readers = kinds.map(({ called, exact = [], beside = [], fine, weaker }) => ({
    grade: called.grade,
    called: words(called.by),
    exact: exact.map(([pattern, grade]) => ({ pattern: words(pattern), grade })),
    beside: beside.map(([pattern, grade]) => ({ pattern: words(pattern), grade })),
    fine: words(fine ? fine + '|' + anywhere : anywhere),
    weaker: weaker ? words(weaker) : undefined,
}));

/** Small letters without accents, single spaces, and a comma wherever a new thought starts. */
function prepare(name: string) {

    return name
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replaceAll('ß', 'ss')
        .replace(/\s+/g, ' ')
        .replace(squares, 'profile')
        .replace(measures, ' ')
        .replace(/(?<=\d)\/(?=\d)/g, ' ')
        .replace(/[,;:/()[\]|–—]| - /g, ' , ')
        .replace(/[-_.+'"]/g, ' ')
        .replace(joined, '$1 $2')
        .replace(covering, ' ')
        .replace(/ +/g, ' ')
        .trim();
}

/**
 * The grade behind the free-text material name of a part, or nothing when the name says too little.
 * Every word has to be known to belong to one kind of material. An unknown one may stand for foam,
 * a casting or a weak alloy, so somebody has to pick the grade then.
 */
export function gradeFor(material: string): (Grade & { id: GradeId }) | undefined {

    if (material.length > LONGEST) return undefined;

    const name = prepare(material);

    const found = new Set<GradeId>();

    for (const { grade, called, exact, beside, fine, weaker } of readers) {

        let rest = name;

        const own = new Set<GradeId>();

        /** Takes the names of grades out of what is left to read. */
        const take = (grades: typeof exact) => {

            for (const { pattern, grade } of grades) {

                const left = rest.replace(pattern, ' ');

                if (left !== rest) own.add(grade);

                rest = left;
            }
        };

        take(exact);

        const unnamed = rest.replace(called, ' ');

        if (unnamed !== rest) {

            rest = unnamed;

            take(beside);
        } else if (!own.size) continue;

        if (weaker && !own.size && rest.search(weaker) >= 0) continue;

        if (/[^ ,]/.test(rest.replace(/ +/g, ' ').replace(fine, ' '))) continue;

        if (own.size > 1) return undefined;

        found.add([...own][0] ?? grade);
    }

    const [only, other] = found;

    return only && !other ? gradeOf(only) : undefined;
}
