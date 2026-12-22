import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import ts from 'typescript';

import { recipes, type Recipe } from './recipes.ts';

const MAX_LENGTH = 6000;

const MAX_RECIPES = 2;

/** Score of an entry that the query names. */
const EXACT = 60;

/** One function, class member or type of the replicad typings. Overloads share an entry. */
interface ApiEntry {
    name: string;
    owner?: string;
    signatures: string[];
    doc: string;
}

// The classes a design works with, under the name their variables have in practice.
const owners: Record<string, string> = {
    _3DShape: 'Shape3D',
    Shape: 'Shape',
    _1DShape: 'Edge',
    Edge: 'Edge',
    Face: 'Face',
    Drawing: 'Drawing',
    DrawingPen: 'DrawingPen',
    GenericSketcher: 'DrawingPen',
    BaseSketcher2d: 'DrawingPen',
    Sketch: 'Sketch',
    EdgeFinder: 'EdgeFinder',
    FaceFinder: 'FaceFinder',
    CornerFinder: 'CornerFinder',
    Finder3d: 'EdgeFinder | FaceFinder',
    Finder: 'EdgeFinder | FaceFinder | CornerFinder',
    Plane: 'Plane',
    BoundingBox: 'BoundingBox',
    Vector: 'Vector',
};

// Kernel plumbing, file access and the mesh kernel are out of reach for a design.
const unusable =
    /^(get(OC|Manifold|Font)|set(OC|Manifold)|loadFont|import\w+|export\w+|createAssembly|blob\w+|(de)?serialize\w*|localGC|GCWith\w+|castAndDelete|cast|downcast|iterTopo|to?SVG\w*|meshShape|mesh|meshEdges|delete|hashCode|Manifold\w+|MeshShape\w*)$|^_/;

const kernelTypes = /\b(gp_|TopoDS_|TopAbs_|Geom\w*_|BRep|Bnd_|Law_|TDocStd|Adaptor3d|GProp|OpenCascade|Manifold)/;

// What the typings leave out and what usually goes wrong.
const notes: Record<string, string> = {
    'Shape.translate': 'Uses up the shape. Call .clone() first to keep the original.',
    'Shape.rotate': 'Angle in degrees. Uses up the shape. Call .clone() first to keep the original.',
    'Shape.mirror': 'Uses up the shape. Call .clone() first to keep the original.',
    'Shape.scale': 'Uses up the shape. Call .clone() first to keep the original.',
    'Shape3D.fuse': 'Overlap the solids by at least 0.1 mm instead of letting faces touch.',
    'Shape3D.cut': 'Let the tool stick out of the solid by at least 0.1 mm instead of ending on its face.',
    'Shape3D.fillet': 'Fails when the radius is larger than an adjacent edge or wall allows. Fillet before cutting small details.',
    'Shape3D.shell': 'The wall grows inwards from the current faces. Fillet the outside before shelling.',
    'Drawing.sketchOnPlane':
        'Extrudes along +Z from XY, +X from YZ, -Y from XZ, +Y from ZX. On XZ, x stays world X and y is world Z. The origin number moves the plane along its normal.',
    'Drawing.rotate': 'Angle in degrees. Returns a new drawing and keeps the original.',
    'Drawing.translate': 'Returns a new drawing and keeps the original.',
    'Sketch.extrude': 'A negative distance extrudes backwards. Uses up the sketch.',
    'Sketch.revolve': 'Turns around Z by default, angle in degrees. Keep the profile on one side of the axis.',
    'Sketch.loftWith': 'Every section needs its own plane or height.',
    'Sketch.sweepSketch': 'The callback draws the section: (plane, origin) => sketchCircle(2, { plane, origin }).',
    drawText: 'Not available: designs have no font file.',
    sketchText: 'Not available: designs have no font file.',
    textBlueprints: 'Not available: designs have no font file.',
    makeCylinder: 'location is the centre of the base, direction defaults to +Z.',
    makeBox: 'Takes two opposite corners, not a size.',
    drawRoundedRectangle: 'Centred on the origin.',
    drawPolysides: 'radius reaches the corners. Across flats / 2 is radius * cos(180° / sides).',
};

/** Shown for an empty or unknown query. */
export const apiGroups: readonly { name: string; members: string[] }[] = [
    { name: 'Solids', members: ['makeBox', 'makeCylinder', 'makeSphere', 'makeEllipsoid', 'makeCompound'] },
    {
        name: '2D drawings',
        members: ['draw', 'drawRectangle', 'drawRoundedRectangle', 'drawCircle', 'drawEllipse', 'drawPolysides', 'drawPointsInterpolation', 'drawParametricFunction'],
    },
    {
        name: 'Pen (DrawingPen, after draw)',
        members: [
            'lineTo',
            'line',
            'hLine',
            'vLine',
            'polarLine',
            'threePointsArcTo',
            'tangentArcTo',
            'sagittaArcTo',
            'smoothSplineTo',
            'customCorner',
            'close',
            'closeWithMirror',
            'done',
        ],
    },
    { name: 'Drawing', members: ['cut', 'fuse', 'intersect', 'offset', 'fillet', 'chamfer', 'translate', 'rotate', 'mirror', 'scale', 'sketchOnPlane'] },
    { name: 'Sketch to solid', members: ['extrude', 'revolve', 'loftWith', 'sweepSketch', 'sketchCircle', 'sketchRectangle', 'sketchHelix', 'makeHelix', 'assembleWire'] },
    { name: 'Shape3D', members: ['fuse', 'cut', 'intersect', 'fillet', 'chamfer', 'shell', 'draft', 'cutPlane', 'translate', 'rotate', 'mirror', 'scale', 'clone'] },
    {
        name: 'Finders (e => ..., f => ...)',
        members: ['inDirection', 'inPlane', 'parallelTo', 'ofCurveType', 'ofLength', 'ofSurfaceType', 'atDistance', 'containsPoint', 'inBox', 'when', 'either', 'not', 'atPoint'],
    },
    { name: 'Measuring', members: ['measureVolume', 'measureArea', 'measureLength', 'measureDistanceBetween', 'boundingBox'] },
];

const oneLine = (text: string) =>
    text
        .replace(/\/\*\*[\s\S]*?\*\//g, '')
        .replace(/\s+/g, ' ')
        .trim();

function documentation(node: ts.Node) {

    const text = ts
        .getJSDocCommentsAndTags(node)
        .filter(ts.isJSDoc)
        .map((entry) => ts.getTextOfJSDocComment(entry.comment) ?? '')
        .join(' ');

    return oneLine(text);
}

function parseTypings(path: string) {

    const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);

    const entries = new Map<string, ApiEntry>();

    function add(name: string, owner: string | undefined, signature: string, doc: string) {

        if (unusable.test(name) || kernelTypes.test(signature)) return;

        const id = owner ? owner + '.' + name : name;

        const entry = entries.get(id) ?? { name, owner, signatures: [], doc: '' };

        if (!entry.signatures.includes(signature)) entry.signatures.push(signature);
        entry.doc ||= doc;
        entries.set(id, entry);
    }

    for (const statement of file.statements) {

        if (ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement)) {

            const name = statement.name?.text ?? '';

            const owner = Object.hasOwn(owners, name) ? owners[name] : undefined;

            if (!owner) {

                if (ts.isInterfaceDeclaration(statement)) add(name, undefined, oneLine(statement.getText(file)).replace(/^export declare /, ''), documentation(statement));

                continue;
            }

            for (const member of statement.members) {

                const hidden =
                    ts.canHaveModifiers(member) &&
                    ts
                        .getModifiers(member)
                        ?.some(({ kind }) => kind === ts.SyntaxKind.PrivateKeyword || kind === ts.SyntaxKind.ProtectedKeyword || kind === ts.SyntaxKind.AbstractKeyword);

                if (hidden || !member.name) continue;

                const text = oneLine(member.getText(file)).replace(/;$/, '');

                add(member.name.getText(file), owner, owner + '.' + (ts.isGetAccessor(member) ? text.replace(/^get (\w+)\(\)/, '$1') : text), documentation(member));
            }

            continue;
        }

        const text = oneLine(statement.getText(file)).replace(/^(export )?declare (function |const |type )?/, '');

        const doc = documentation(statement);

        if (ts.isFunctionDeclaration(statement) && statement.name) add(statement.name.text, undefined, text, doc);

        if (ts.isTypeAliasDeclaration(statement)) add(statement.name.text, undefined, 'type ' + text, doc);

        // export const makeBox: (corner1: Point, corner2: Point) => Solid
        if (ts.isVariableStatement(statement)) {

            for (const { name, type } of statement.declarationList.declarations) {

                if (!ts.isIdentifier(name)) continue;

                const signature =
                    type && ts.isFunctionTypeNode(type)
                        ? name.text + '(' + type.parameters.map((p) => oneLine(p.getText(file))).join(', ') + '): ' + oneLine(type.type.getText(file))
                        : name.text + ': ' + oneLine(type?.getText(file) ?? 'unknown');

                add(name.text, undefined, signature, doc);
            }
        }
    }

    return entries;
}

let cached: ApiEntry[] | undefined;

/** The API a design can import, read once from the installed package. */
export function readApi(): ApiEntry[] {

    if (cached) return cached;

    const folder = dirname(createRequire(import.meta.url).resolve('replicad'));

    const entries = parseTypings(join(folder, 'replicad.d.ts'));

    // The functional entry point repeats some functions with better comments. Designs cannot import it.
    for (const [id, { doc }] of parseTypings(join(folder, 'shape-functions.d.ts'))) {

        const entry = entries.get(id);

        if (entry) entry.doc ||= doc;
    }

    cached = [...entries.values()];

    return cached;
}

const synonyms: Record<string, string[]> = {
    round: ['fillet'],
    rounding: ['fillet'],
    bevel: ['chamfer'],
    hollow: ['shell'],
    union: ['fuse'],
    join: ['fuse'],
    merge: ['fuse'],
    combine: ['fuse', 'compound'],
    subtract: ['cut'],
    difference: ['cut'],
    boolean: ['fuse', 'cut', 'intersect'],
    move: ['translate'],
    position: ['translate'],
    turn: ['rotate'],
    copy: ['clone'],
    duplicate: ['clone'],
    pattern: ['circular', 'linear'],
    array: ['pattern'],
    cone: ['loft', 'taper'],
    torus: ['revolve'],
    donut: ['revolve'],
    pipe: ['sweep', 'tube'],
    helical: ['helix'],
    thread: ['helix', 'bolt'],
    threaded: ['thread'],
    screw: ['bolt'],
    hexagon: ['hex', 'polysides'],
    polygon: ['polysides'],
    lathe: ['revolve'],
    spline: ['smooth'],
    curve: ['spline', 'arc'],
    select: ['finder'],
    selector: ['finder'],
    volume: ['measure'],
    sketch: ['draw'],
    tire: ['tyre'],
    axle: ['shaft'],
    pivot: ['hinge'],
    box: ['makebox'],
    cylinder: ['makecylinder'],
    sphere: ['makesphere'],
};

const stem = (word: string) => (word.length > 4 ? word.replace(/(ings?|ed|es|s)$/, '') : word);

const words = (text: string) =>
    text
        .replace(/([a-z\d])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .split(/[^a-z\d]+/)
        .filter((word) => word.length > 1);

const ignored = new Set([
    'the',
    'and',
    'for',
    'with',
    'how',
    'to',
    'of',
    'in',
    'on',
    'an',
    'make',
    'create',
    'build',
    'use',
    'using',
    'replicad',
    'design',
    'shape',
    'part',
    'function',
    'from',
    'my',
    'do',
    'is',
]);

interface Term {
    text: string;
    weight: number;
}

function readQuery(query: string): Term[] {

    const typed = words(query.slice(0, 300)).slice(0, 12);

    const useful = typed.filter((word) => !ignored.has(word));

    // Half of the API starts with draw or sketch, so these words say little next to others.
    const base = (useful.length ? useful : typed).map((word) => ({ text: stem(word), weight: /^(draw|sketch)/.test(word) ? 0.3 : 1 }));

    return [...base, ...typed.flatMap((word) => (Object.hasOwn(synonyms, word) ? synonyms[word] : []).map((text) => ({ text: stem(text), weight: 0.6 })))];
}

/** 1 for the same word, less for a word that starts with the term. */
function match(term: string, candidates: string[]) {

    let best = 0;

    for (const candidate of candidates) {

        const word = stem(candidate);

        if (word === term) return 1;

        if (term.length > 2 && (word.startsWith(term) || term.startsWith(word)) && word.length > 2) best = 0.6;
    }

    return best;
}

function scoreRecipe({ name, keywords, code }: Recipe, terms: Term[]) {

    const [title, tags, body] = [words(name), words(keywords), words(code)];

    return terms.reduce((sum, { text, weight }) => sum + weight * (10 * match(text, title) + 6 * match(text, tags) + (body.some((word) => stem(word) === text) ? 1 : 0)), 0);
}

// "cut" alone asks for a function. In "rack and pinion" the word "and" does not.
const asksFor = (name: string, typed: string[]) => typed.includes(name.toLowerCase()) && (typed.length === 1 || /[A-Z]/.test(name));

function scoreEntry({ name, owner, doc, signatures }: ApiEntry, terms: Term[], typed: string[]) {

    const parts = words(name);

    let score = asksFor(name, typed) ? EXACT : 0;

    // "edge finder" and "FaceFinder" ask for everything the class can do.
    if (owner?.split(' | ').some((entry) => typed.join('') === entry.toLowerCase())) score += 20;

    for (const { text, weight } of terms) {

        const hit = match(text, parts);

        // A short name that is all about the term beats a long one that mentions it.
        score += weight * (hit ? (hit * 24) / Math.sqrt(parts.length) : 0);
        score += weight * 3 * match(text, words(doc));

        if (owner) score += weight * 5 * match(text, words(owner));
    }

    if (score && signatures[0].startsWith('type ')) score *= 0.5;

    // Members of the classes that every design touches come first.
    return score && owner && /^(Shape3D|Drawing|Sketch)$/.test(owner) ? score + 2 : score;
}

function printEntry({ name, owner, signatures, doc }: ApiEntry) {

    const note = notes[owner ? owner + '.' + name : name];

    const text = [doc.length > 320 ? doc.slice(0, 317).trimEnd() + '...' : doc, note].filter(Boolean).join(' ');

    return signatures.map((line) => (line.length > 420 ? line.slice(0, 417) + '...' : line)).join('\n') + (text ? '\n    ' + text : '');
}

const printRecipe = ({ name, code }: Recipe) => '## ' + name + '\n```ts\n' + code.trim() + '\n```';

function overview(query: string) {

    const known = query.trim() ? 'Nothing matches "' + query.trim().replace(/\s+/g, ' ').slice(0, 80) + '". ' : '';

    return (
        known +
        'Search for one of these.\n\nTested recipes: ' +
        recipes.map(({ name }) => name).join('; ') +
        '\n\nAPI of replicad 1.2.2:\n' +
        apiGroups.map(({ name, members }) => '- ' + name + ': ' + members.join(', ')).join('\n')
    );
}

/** Signatures and tested snippets for a query, most relevant first. At most about 6000 characters. */
function search(query: string): string {

    const terms = readQuery(query);

    if (!terms.length) return overview(query);

    const typed = query
        .toLowerCase()
        .split(/[^a-z\d]+/)
        .filter(Boolean);

    const rank = <Item>(items: readonly Item[], score: (item: Item) => number) => items.map((item) => ({ item, score: score(item) })).sort((a, b) => b.score - a.score);

    const entries = rank(readApi(), (entry) => scoreEntry(entry, terms, typed)).filter(({ score }) => score >= 4);

    // Asking for a function by name puts its signature first, with a recipe that calls it.
    const exact = entries[0]?.score >= EXACT;

    const calling = recipes.filter(({ code }) => exact && code.includes(entries[0].item.name + '('));

    const found = calling.length
        ? rank(calling, (recipe) => scoreRecipe(recipe, terms)).slice(0, 1)
        : rank(recipes, (recipe) => scoreRecipe(recipe, terms)).filter(({ score }) => score >= 4);

    // A second recipe only when it is about as good a match as the first.
    const examples = found.filter(({ score }, i) => i < MAX_RECIPES && score >= found[0].score * 0.6).map(({ item }) => printRecipe(item));

    if (!entries.length && !examples.length) return overview(query);

    let left = MAX_LENGTH - 120;

    const signatures: string[] = [];

    const code: string[] = [];

    function take(target: string[], blocks: string[], budget: number) {

        for (const block of blocks) {

            if (block.length + 1 > Math.min(budget, left)) continue;
            target.push(block);
            budget -= block.length + 1;
            left -= block.length + 1;
        }
    }

    const lines = entries.filter(({ score }) => score >= Math.min(entries[0].score, 40) * 0.25).map(({ item }) => printEntry(item));

    take(signatures, lines.slice(0, 4), 2200);
    take(code, examples, left);
    take(signatures, lines.slice(4, 14), left);

    const api = signatures.length ? 'Signatures (replicad 1.2.2, import from "replicad"):\n' + signatures.join('\n') : '';

    const examplesText = code.length ? 'Tested design.ts, lengths in mm:\n' + code.join('\n') : '';

    return (exact ? [api, examplesText] : [examplesText, api]).filter(Boolean).join('\n\n');
}

export const $$cadReference = { search } as const;
