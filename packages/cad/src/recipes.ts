export interface Recipe {
    name: string;
    /** Words a designer might search for that the name does not contain. */
    keywords: string;
    /** A complete design.ts in millimetres. recipes.test.ts compiles every one. */
    code: string;
}

/** Tested building blocks for common mechanical features. */
export const recipes: readonly Recipe[] = [
    {
        name: 'Rounded plate with holes',
        keywords: 'box base mounting plate corner radius drill hole countersink screw drawRoundedRectangle',
        code: `
import { drawCircle, drawRoundedRectangle, makeCylinder } from 'replicad';

export function design() {
    // Draw in 2D, cut the holes there, then extrude once: faster and safer than solid booleans.
    let outline = drawRoundedRectangle(80, 50, 6);
    for (const x of [-32, 32]) for (const y of [-17, 17]) outline = outline.cut(drawCircle(2.2).translate(x, y));
    let plate = outline.sketchOnPlane('XY').extrude(8);
    // Counterbore for a screw head, 4 mm deep from the top.
    for (const x of [-32, 32]) for (const y of [-17, 17]) plate = plate.cut(makeCylinder(4, 5, [x, y, 4]));
    return { plate };
}`,
    },
    {
        name: 'Fillet and chamfer selected edges',
        keywords: 'edge finder round bevel break sharp edges inDirection inPlane ofLength ofCurveType either and',
        code: `
import { makeBox, makeCylinder } from 'replicad';

export function design() {
    const block = makeBox([-30, -20, 0], [30, 20, 15])
        .fillet(6, (e) => e.inDirection('Z')) // the four vertical corners
        .chamfer(1.5, (e) => e.inPlane('XY', 15)) // every edge of the top face
        .cut(makeCylinder(8, 20, [0, 0, -2]))
        // Only the circular edge of the bore on the bottom face.
        .fillet(1, (e) => e.ofCurveType('CIRCLE').inPlane('XY', 0).atDistance(8, [0, 0, 0]));
    return { block };
}`,
    },
    {
        name: 'Hollow enclosure with a lid',
        keywords: 'shell box case housing cover wall thickness hollow container lip',
        code: `
import { drawRoundedRectangle } from 'replicad';

export function design() {
    const wall = 2;
    const gap = 0.2;
    // shell() removes the faces the finder selects and keeps a wall of this thickness inside.
    const body = drawRoundedRectangle(80, 50, 8)
        .sketchOnPlane('XY')
        .extrude(30)
        .fillet(3, (e) => e.inPlane('XY', 0))
        .shell(wall, (f) => f.inPlane('XY', 30));
    // The lid rests on the rim. Its lip fits into the body with 0.2 mm clearance.
    const lip = drawRoundedRectangle(80 - 2 * (wall + gap), 50 - 2 * (wall + gap), 8 - wall - gap)
        .sketchOnPlane('XY', 27)
        .extrude(4);
    const lid = drawRoundedRectangle(80, 50, 8).sketchOnPlane('XY', 30).extrude(3).chamfer(1, (e) => e.inPlane('XY', 33)).fuse(lip);
    return { body, lid };
}`,
    },
    {
        name: 'Tube, bushing or spacer',
        keywords: 'pipe ring sleeve washer hollow cylinder concentric drawCircle',
        code: `
import { drawCircle } from 'replicad';

function tube(outer: number, inner: number, length: number) {
    return drawCircle(outer).cut(drawCircle(inner)).sketchOnPlane('XY').extrude(length);
}

export function design() {
    const bushing = tube(8, 5.2, 20).chamfer(0.6, (e) => e.inPlane('XY', 20));
    // A flange on the same axis.
    const flanged = tube(14, 8.2, 3).fuse(tube(10, 8.2, 16));
    return { bushing, flanged };
}`,
    },
    {
        name: 'Revolved pulley',
        keywords: 'revolve lathe turned part groove belt v-belt sheave rope drum profile',
        code: `
import { draw, makeBox } from 'replicad';

export function design() {
    // Half profile on XZ: x is the radius, y is the height. revolve() turns it around Z.
    const pulley = draw([4, 0])
        .lineTo([30, 0])
        .lineTo([30, 3])
        .lineTo([22, 6])
        .lineTo([22, 9])
        .lineTo([30, 12])
        .lineTo([30, 15])
        .lineTo([4, 15])
        .close()
        .sketchOnPlane('XZ')
        .revolve()
        // Keyway through the bore.
        .cut(makeBox([-1.5, 0, -1], [1.5, 5.8, 16]));
    return { pulley };
}`,
    },
    {
        name: 'Revolved knob with grip',
        keywords: 'revolve handle dial button turned smooth curve knurl flutes grip spline',
        code: `
import { draw, makeCylinder } from 'replicad';

export function design() {
    let knob = draw([0, 0])
        .hLine(16)
        .vLine(3)
        .smoothSplineTo([13, 14], { endTangent: [0, 1] })
        .tangentArcTo([9, 18])
        .hLineTo(0)
        .close()
        .sketchOnPlane('XZ')
        .revolve();
    // Finger flutes around the side.
    for (let i = 0; i < 12; i++) {
        const a = (i * Math.PI) / 6;
        knob = knob.cut(makeCylinder(2, 16, [17 * Math.cos(a), 17 * Math.sin(a), 3]));
    }
    // D-shaped shaft hole, 0.2 mm clearance.
    const shaft = makeCylinder(3.2, 12, [0, 0, -1]);
    knob = knob.cut(shaft.cut(shaft.clone().translate(5.4, 0, 0)));
    return { knob };
}`,
    },
    {
        name: 'Wheel with rim, spokes and tyre',
        keywords: 'tire rubber hub vehicle car robot tread revolve spoke',
        code: `
import { draw, drawCircle, drawRectangle } from 'replicad';

export function design() {
    const width = 18;
    // Wheel axis is Z, centred on the origin.
    const ring = drawCircle(32).cut(drawCircle(27)).sketchOnPlane('XY', -width / 2).extrude(width);
    let web = drawCircle(9);
    for (let i = 0; i < 5; i++) web = web.fuse(drawRectangle(22, 7).translate(18, 0).rotate(i * 72));
    const rim = web.cut(drawCircle(4.2)).sketchOnPlane('XY', -4).extrude(8).fuse(ring);
    // Tyre: x is the radius, y the width. The rounded shoulders touch the ground on a flat tread.
    const half = width / 2;
    const tyre = draw([32, -half])
        .lineTo([36, -half - 1])
        .threePointsArcTo([42, -half + 5], [40.5, -half + 0.8])
        .lineTo([42, half - 5])
        .threePointsArcTo([36, half + 1], [40.5, half - 0.8])
        .lineTo([32, half])
        .close()
        .sketchOnPlane('XZ')
        .revolve();
    return { rim, tyre };
}`,
    },
    {
        name: 'Loft and taper',
        keywords: 'transition funnel cone square to round adapter nozzle draft tapered loftWith extrusionProfile endFactor pyramid',
        code: `
import { drawCircle, drawRoundedRectangle } from 'replicad';

export function design() {
    // Square to round. Every section needs its own height.
    const adapter = drawRoundedRectangle(40, 40, 4)
        .sketchOnPlane('XY')
        .loftWith([drawCircle(15).sketchOnPlane('XY', 20), drawCircle(10).sketchOnPlane('XY', 35)], { ruled: false });
    // A straight taper: the top is 60 % of the bottom.
    const post = drawRoundedRectangle(20, 12, 3).sketchOnPlane('XY').extrude(50, { extrusionProfile: { profile: 'linear', endFactor: 0.6 } });
    // A cone frustum.
    const cone = drawCircle(12).sketchOnPlane('XY').loftWith(drawCircle(5).sketchOnPlane('XY', 18));
    return { adapter, post, cone };
}`,
    },
    {
        name: 'Sweep along a path',
        keywords: 'bent pipe handle wire rod tube hook cable frame sweepSketch bend curve path',
        code: `
import { draw, sketchCircle } from 'replicad';

export function design() {
    // The path lies on XZ: x to the right, y is world Z. Fillets keep the bends smooth.
    const path = () => draw([0, 0]).vLine(40).customCorner(12).hLine(60).customCorner(12).vLine(-40).done().sketchOnPlane('XZ');
    const handle = path().sweepSketch((plane, origin) => sketchCircle(5, { plane, origin }));
    // A pipe: sweep the bore along the same path and cut it.
    const pipe = path()
        .sweepSketch((plane, origin) => sketchCircle(5, { plane, origin }))
        .cut(path().sweepSketch((plane, origin) => sketchCircle(3.5, { plane, origin })));
    return { handle, pipe };
}`,
    },
    {
        name: 'Compression spring',
        keywords: 'helix coil helical spring wire sketchHelix sweep suspension shock',
        code: `
import { makeBox, sketchCircle, sketchHelix } from 'replicad';

function spring(radius: number, wire: number, pitch: number, turns: number) {
    // radius is measured to the centre of the wire. Keep pitch above 2.2 × wire so coils stay apart.
    return sketchHelix(pitch, pitch * turns, radius).sweepSketch((plane, origin) => sketchCircle(wire, { plane, origin }), { frenet: true });
}

export function design() {
    const length = 6 * 5;
    // Cut both ends flat, like a ground spring, so that it can stand on a plate.
    const coil = spring(10, 1.2, 5, 7)
        .translate(0, 0, -2.5)
        .intersect(makeBox([-20, -20, 0], [20, 20, length]));
    return { coil };
}`,
    },
    {
        name: 'Torsion spring with legs',
        keywords: 'helix coil spring arm legs clothespin mousetrap return spring',
        code: `
import { Sketch, assembleWire, makeHelix, makeLine, sketchCircle } from 'replicad';

export function design() {
    const [radius, wire, pitch, turns, leg] = [8, 1, 2.6, 4.25, 25];
    const climb = pitch / (2 * Math.PI * radius);
    const end = turns * 2 * Math.PI;
    const [c, s] = [Math.cos(end), Math.sin(end)];
    const top = pitch * turns;
    // The legs continue the coil along its tangent, so one sweep makes the whole wire.
    const path = assembleWire([
        makeLine([radius, -leg, -leg * climb], [radius, 0, 0]),
        makeHelix(pitch, top, radius),
        makeLine([radius * c, radius * s, top], [radius * c - leg * s, radius * s + leg * c, top + leg * climb]),
    ]);
    const spring = new Sketch(path).sweepSketch((plane, origin) => sketchCircle(wire, { plane, origin }), { frenet: false });
    return { spring };
}`,
    },
    {
        name: 'Spur gear',
        keywords: 'involute cog teeth pinion transmission gearbox gear pair ratio module',
        code: `
import { draw, drawCircle } from 'replicad';

// Involute flanks at 20° as arcs. Gears mesh when they share the module and their axes are
// module * (teethA + teethB) / 2 apart; turn one so that a tooth faces a gap.
function gear(module: number, teeth: number, thickness: number, bore: number) {
    const pitch = (module * teeth) / 2;
    const base = pitch * Math.cos(Math.PI / 9);
    const [root, tip] = [pitch - 1.25 * module, pitch + module];
    const start = Math.max(root, base);
    const involute = (r: number) => Math.tan(Math.acos(Math.min(1, base / r))) - Math.acos(Math.min(1, base / r));
    // Half the tooth angle at a radius, with a little backlash.
    const half = (r: number) => (Math.PI / 2 - 0.06) / teeth + involute(pitch) - involute(r);
    const at = (r: number, angle: number): [number, number] => [r * Math.cos(angle), r * Math.sin(angle)];
    const middle = (start + tip) / 2;
    const pen = draw(at(root, -half(start)));
    for (let i = 0; i < teeth; i++) {
        const c = (i * 2 * Math.PI) / teeth;
        if (i) pen.lineTo(at(root, c - half(start)));
        if (start > root) pen.lineTo(at(start, c - half(start)));
        pen.threePointsArcTo(at(tip, c - half(tip)), at(middle, c - half(middle)));
        pen.lineTo(at(tip, c + half(tip)));
        pen.threePointsArcTo(at(start, c + half(start)), at(middle, c + half(middle)));
        if (start > root) pen.lineTo(at(root, c + half(start)));
    }
    return pen.close().cut(drawCircle(bore)).sketchOnPlane('XY').extrude(thickness);
}

export function design() {
    const pinion = gear(2, 14, 10, 4);
    // 14 + 28 teeth of module 2: place this one 42 mm away. An even count turns by half a tooth.
    const wheel = gear(2, 28, 10, 6).rotate(180 / 28);
    return { pinion, wheel };
}`,
    },
    {
        name: 'Gear rack',
        keywords: 'rack and pinion linear teeth steering slide',
        code: `
import { draw } from 'replicad';

// Straight 20° flanks. The pitch line is y = 0: a pinion of the same module sits module * teeth / 2 above it.
function rack(module: number, teeth: number, thickness: number, height: number) {
    const step = Math.PI * module;
    const slope = Math.tan(Math.PI / 9);
    const pen = draw([0, -height]).lineTo([0, -1.25 * module]);
    for (let i = 0; i < teeth; i++) {
        const c = (i + 0.5) * step;
        const quarter = step / 4 - 0.03 * module;
        pen.lineTo([c - quarter - 1.25 * module * slope, -1.25 * module]);
        pen.lineTo([c - quarter + module * slope, module]);
        pen.lineTo([c + quarter - module * slope, module]);
        pen.lineTo([c + quarter + 1.25 * module * slope, -1.25 * module]);
    }
    return pen
        .lineTo([teeth * step, -1.25 * module])
        .lineTo([teeth * step, -height])
        .close()
        .sketchOnPlane('XY')
        .extrude(thickness);
}

export function design() {
    const bar = rack(2, 12, 10, 10);
    return { bar };
}`,
    },
    {
        name: 'Bolt circle and circular pattern',
        keywords: 'flange polar array holes around axis repeat rotate copy',
        code: `
import { drawCircle, makeCylinder } from 'replicad';

export function design() {
    let outline = drawCircle(40).cut(drawCircle(12));
    // Holes on a circle: cut them from the drawing.
    for (let i = 0; i < 6; i++) outline = outline.cut(drawCircle(3.3).translate(32, 0).rotate(i * 60));
    let flange = outline.sketchOnPlane('XY').extrude(8);
    // Solids on a circle: rotate() consumes its shape, so copy the original first.
    const stud = makeCylinder(3, 9, [20, 0, 7]);
    for (let i = 0; i < 3; i++) flange = flange.fuse(stud.clone().rotate(i * 120 + 30));
    return { flange };
}`,
    },
    {
        name: 'Linear pattern',
        keywords: 'array grid row repeat fins heat sink comb copies evenly spaced',
        code: `
import { drawCircle, drawRectangle, makeBox } from 'replicad';

export function design() {
    // Fins on a plate. They start 1 mm inside it so that the solids overlap.
    let sink = makeBox([-30, -20, 0], [30, 20, 4]);
    for (let i = 0; i < 9; i++) sink = sink.fuse(makeBox([-28.75 + i * 7, -20, 3], [-27.25 + i * 7, 20, 20]));
    // A grid of holes in a drawing.
    let sheet = drawRectangle(60, 40);
    for (let x = -24; x <= 24; x += 12) for (let y = -12; y <= 12; y += 12) sheet = sheet.cut(drawCircle(3).translate(x, y));
    const panel = sheet.sketchOnPlane('XY').extrude(2);
    return { sink, panel };
}`,
    },
    {
        name: 'Hinge with pin and bore',
        keywords: 'knuckle pivot door joint revolute clearance leaf barrel rotate shaft pin',
        code: `
import { makeBox, makeCylinder } from 'replicad';

export function design() {
    // Axis along Z through the origin. Bore radius = pin radius + 0.2, knuckles 0.3 apart.
    const [pin, bore, barrel] = [3, 3.2, 6];
    const knuckle = (z0: number, z1: number) => makeCylinder(barrel, z1 - z0, [0, 0, z0]);
    const hole = () => makeCylinder(bore, 70, [0, 0, -5]);
    // The leaf reaches into its barrels, then the gaps for the other part are cut out.
    const fixed = makeBox([0, 2, 0], [40, 6, 60])
        .cut(makeCylinder(barrel + 0.4, 20.6, [0, 0, 19.7]))
        .fuse(knuckle(0, 20))
        .fuse(knuckle(40, 60))
        .cut(hole())
        // The pin belongs to this part: closed at both ends, free in the moving barrel.
        .fuse(makeCylinder(pin, 60, [0, 0, 0]))
        .fuse(makeCylinder(bore + 0.5, 2, [0, 0, 0]))
        .fuse(makeCylinder(bore + 0.5, 2, [0, 0, 58]));
    const moving = makeBox([-40, 2, 0], [0, 6, 60])
        .cut(makeCylinder(barrel + 0.4, 20.3, [0, 0, -0.1]))
        .cut(makeCylinder(barrel + 0.4, 20.3, [0, 0, 39.8]))
        .fuse(knuckle(20.3, 39.7))
        .cut(hole());
    return { fixed, moving };
}`,
    },
    {
        name: 'Clevis and tongue',
        keywords: 'fork yoke joint pivot rod end bracket pin lug',
        code: `
import { drawCircle, drawRectangle, makeBox, makeCylinder } from 'replicad';

export function design() {
    // Pivot axis along Z through the origin. Slot 10.4 wide for a 10 mm tongue.
    const lug = (length: number) => drawCircle(10).fuse(drawRectangle(length, 20).translate(length / 2, 0));
    const fork = lug(40)
        .sketchOnPlane('XY', -11)
        .extrude(22)
        .cut(makeBox([-11, -11, -5.2], [16, 11, 5.2]))
        // The pin is part of the fork and crosses the slot.
        .fuse(makeCylinder(4, 22, [0, 0, -11]));
    const tongue = lug(40)
        .cut(drawCircle(4.2))
        .sketchOnPlane('XY', -5)
        .extrude(10)
        .rotate(180);
    return { fork, tongue };
}`,
    },
    {
        name: 'Link or lever arm with two hubs',
        keywords: 'connecting rod crank coupler rocker bar four-bar linkage hull arm hub bore',
        code: `
import { draw, drawCircle, makeCylinder } from 'replicad';

// A slim bar from the origin to [length, 0] with a hub and a bore at each end.
function link(length: number, hub: number, bore: number, thickness: number) {
    const w = hub * 0.6;
    return draw([0, -w])
        .lineTo([length, -w * 0.8])
        .lineTo([length, w * 0.8])
        .lineTo([0, w])
        .close()
        .fuse(drawCircle(hub))
        .fuse(drawCircle(hub * 0.85).translate(length, 0))
        .cut(drawCircle(bore))
        .cut(drawCircle(bore).translate(length, 0))
        .sketchOnPlane('XY')
        .extrude(thickness)
        .chamfer(0.5, (e) => e.inPlane('XY', thickness));
}

export function design() {
    const coupler = link(70, 9, 3.2, 6);
    // A crank with its own pin: start the pin inside the bar.
    const crank = link(30, 9, 3.2, 6).fuse(makeCylinder(4, 6, [30, 0, 0])).fuse(makeCylinder(3, 14, [30, 0, 0]));
    return { coupler, crank };
}`,
    },
    {
        name: 'Ball bearing',
        keywords: 'bearing race ring balls roller rolling element groove raceway',
        code: `
import { draw, makeCompound, makeSphere } from 'replicad';

export function design() {
    const [bore, outside, width, ball, middle] = [10, 26, 9, 3.4, 18];
    // Both races are half profiles (x = radius) with a groove 0.1 mm larger than the ball.
    const groove = ball + 0.1;
    const edge = 0.55 * ball;
    const rise = Math.sqrt(groove ** 2 - edge ** 2);
    const inner = draw([bore, -width / 2])
        .lineTo([middle - edge, -width / 2])
        .lineTo([middle - edge, -rise])
        .threePointsArcTo([middle - edge, rise], [middle - groove, 0])
        .lineTo([middle - edge, width / 2])
        .lineTo([bore, width / 2])
        .close()
        .sketchOnPlane('XZ')
        .revolve();
    const outer = draw([outside, -width / 2])
        .lineTo([middle + edge, -width / 2])
        .lineTo([middle + edge, -rise])
        .threePointsArcTo([middle + edge, rise], [middle + groove, 0])
        .lineTo([middle + edge, width / 2])
        .lineTo([outside, width / 2])
        .close()
        .sketchOnPlane('XZ')
        .revolve();
    const balls = makeCompound(Array.from({ length: 9 }, (_, i) => makeSphere(ball).translate(middle, 0, 0).rotate(i * 40)));
    return { inner, outer, balls };
}`,
    },
    {
        name: 'Slots',
        keywords: 'elongated hole obround oblong adjustment groove keyway pocket stadium',
        code: `
import { draw, drawRoundedRectangle } from 'replicad';

// Width across, length between the outer ends, centred on the origin along x.
function slot(length: number, width: number) {
    const [x, r] = [(length - width) / 2, width / 2];
    return draw([-x, -r]).hLine(2 * x).threePointsArcTo([x, r], [x + r, 0]).hLine(-2 * x).threePointsArcTo([-x, -r], [-x - r, 0]).close();
}

export function design() {
    const plate = drawRoundedRectangle(70, 40, 5)
        .cut(slot(30, 6.4).translate(0, 10))
        .cut(slot(20, 6.4).rotate(90).translate(-25, -5))
        .sketchOnPlane('XY')
        .extrude(6)
        // A blind pocket from the top: sketch it at the pocket floor and extrude past the surface.
        .cut(slot(36, 9).translate(10, -10).sketchOnPlane('XY', 3).extrude(4));
    return { plate };
}`,
    },
    {
        name: 'L, U, I, T and cross profiles',
        keywords: 'beam angle channel extrusion section girder rail aluminium profile bracket plus',
        code: `
import { draw, drawRectangle } from 'replicad';

export function design() {
    const [w, h, t] = [30, 40, 4];
    const corner = draw([0, 0]).hLine(w).vLine(t).hLineTo(t).vLineTo(h).hLineTo(0).close();
    const web = drawRectangle(t, h - t);
    const flange = drawRectangle(w, t);
    // Drawn on YZ a profile extrudes along +X, on XY along +Z, on XZ towards -Y.
    const bar = (profile: typeof web) => profile.sketchOnPlane('YZ').extrude(80);
    const angle = bar(corner.fillet(3, (c) => c.atPoint([t, t])));
    const channel = bar(drawRectangle(w, h).cut(drawRectangle(w, h - 2 * t).translate(t, 0)));
    const beam = bar(web.fuse(flange.translate(0, h / 2 - t / 2)).fuse(flange.translate(0, -h / 2 + t / 2)));
    const cross = bar(flange.fuse(drawRectangle(t, w)));
    return { angle, channel, beam, cross };
}`,
    },
    {
        name: 'Hex bolt and nut with cosmetic thread',
        keywords: 'screw fastener hexagon thread substitute grooves drawPolysides head washer M8 M6',
        code: `
import { drawCircle, drawPolysides, makeCylinder } from 'replicad';

export function design() {
    // M8: 13 mm across flats, so the corner radius is 6.5 / cos 30°.
    const [major, corner] = [4, 6.5 / Math.cos(Math.PI / 6)];
    let bolt = drawPolysides(corner, 6).sketchOnPlane('XY', -5.3).extrude(5.3).fuse(makeCylinder(major, 30, [0, 0, -0.5]));
    // Thread substitute: rings look like a thread and build fast. A real helical thread is slow and rarely needed.
    const ring = drawCircle(major + 1).cut(drawCircle(major - 0.5)).sketchOnPlane('XY').extrude(0.6);
    for (let z = 13; z < 28.5; z += 1.25) bolt = bolt.cut(ring.clone().translate(0, 0, z));
    bolt = bolt.chamfer(0.4, (e) => e.inPlane('XY', 29.5));
    // Plain bore: no thread needed for the fit.
    const nut = drawPolysides(corner, 6).cut(drawCircle(major + 0.2)).sketchOnPlane('XY').extrude(6.5);
    return { bolt, nut };
}`,
    },
    {
        name: 'Cam',
        keywords: 'eccentric follower lobe egg profile rotary to linear drawPointsInterpolation parametric',
        code: `
import { drawCircle, drawParametricFunction, makeCylinder } from 'replicad';

export function design() {
    const [base, lift, bore] = [15, 8, 4.2];
    // Rest over half a turn, then a smooth rise and return: no jumps in speed for the follower.
    const radius = (a: number) => base + (a > Math.PI ? lift * Math.sin(a - Math.PI) ** 2 : 0);
    const cam = drawParametricFunction((t) => [radius(t) * Math.cos(t), radius(t) * Math.sin(t)], { start: 0, stop: 2 * Math.PI, pointsCount: 120, closeShape: true })
        .cut(drawCircle(bore))
        .sketchOnPlane('XY')
        .extrude(8);
    // The simplest cam is a disc with its shaft off centre.
    const eccentric = drawCircle(15).cut(drawCircle(bore).translate(5, 0)).sketchOnPlane('XY').extrude(8).fuse(makeCylinder(7, 14, [5, 0, 0]).cut(makeCylinder(bore, 16, [5, 0, -1])));
    return { cam, eccentric };
}`,
    },
    {
        name: 'Bracket with ribs',
        keywords: 'gusset stiffener angle bracket wall mount shelf triangular rib support strengthen',
        code: `
import { draw, drawCircle, drawRectangle, makeCylinder } from 'replicad';

export function design() {
    const [w, t] = [60, 5];
    const foot = drawRectangle(w, 50).translate(0, 25).sketchOnPlane('XY').extrude(t);
    // A drawing on XZ extrudes towards -Y, so a negative distance builds towards +Y.
    const wall = drawRectangle(w, 50).cut(drawCircle(6).translate(0, 12)).translate(0, 25).sketchOnPlane('XZ').extrude(-t);
    let bracket = foot.fuse(wall);
    // Triangular ribs on YZ. They reach 1 mm into both plates.
    const rib = draw([t - 1, t - 1]).lineTo([40, t - 1]).lineTo([t - 1, 40]).close();
    for (const x of [-27, 22]) bracket = bracket.fuse(rib.sketchOnPlane('YZ', x).extrude(5));
    for (const x of [-15, 15]) bracket = bracket.cut(makeCylinder(2.7, 10, [x, 35, -2]));
    return { bracket };
}`,
    },
    {
        name: 'Lattice and lightening holes',
        keywords: 'honeycomb grid truss perforated mesh lightweight infill hexagon ribs isogrid',
        code: `
import { drawCircle, drawPolysides, drawRoundedRectangle } from 'replicad';

export function design() {
    // Honeycomb: cut all cells from one drawing, keep a solid frame around them.
    const [cell, wall] = [5, 1.6];
    const dx = cell * Math.sqrt(3) + wall;
    let field = drawRoundedRectangle(90, 60, 4);
    for (let row = -3; row <= 3; row++)
        for (let column = -4; column <= 4; column++) {
            const x = (column + (row % 2 ? 0.5 : 0)) * dx;
            const y = row * dx * (Math.sqrt(3) / 2);
            if (Math.abs(x) + cell < 41 && Math.abs(y) + cell < 27) field = field.cut(drawPolysides(cell, 6).translate(x, y));
        }
    const panel = field.sketchOnPlane('XY').extrude(4);
    // A lightened disc.
    let disc = drawCircle(35).cut(drawCircle(5));
    for (let i = 0; i < 6; i++) disc = disc.cut(drawCircle(8).translate(21, 0).rotate(i * 60));
    return { panel, disc: disc.sketchOnPlane('XY').extrude(5) };
}`,
    },
    {
        name: 'Mirrored left and right parts',
        keywords: 'mirror symmetric symmetry half opposite hand copy clone reflect',
        code: `
import { draw, makeCylinder } from 'replicad';

export function design() {
    const left = draw([0, 0]).hLine(-40).vLine(8).lineTo([-10, 20]).hLineTo(0).close().sketchOnPlane('XY').extrude(6).cut(makeCylinder(2, 10, [-32, 4, -2]));
    // mirror() consumes its shape: copy first when both hands are needed.
    const right = left.clone().mirror('YZ');
    // One symmetric part: draw half the outline from the axis and mirror the pen.
    const whole = draw([0, 0]).hLine(30).vLine(10).lineTo([8, 25]).lineTo([0, 25]).closeWithMirror().sketchOnPlane('XY').extrude(6);
    return { left, right, whole };
}`,
    },
    {
        name: 'Snap hook and living details',
        keywords: 'clip latch cantilever snap fit hook catch flexible',
        code: `
import { draw, makeBox } from 'replicad';

export function design() {
    // Side view of a cantilever hook on XZ: 1.6 mm beam, 1.2 mm catch, 30° lead-in.
    const hook = draw([0, 0]).hLine(1.6).vLine(18).hLine(1.2).lineTo([1.6, 22]).hLineTo(0.4).lineTo([0, 21]).close().fillet(0.4, (c) => c.atPoint([1.6, 18])).sketchOnPlane('XZ').extrude(-8);
    const clip = makeBox([-20, 0, -3], [4, 8, 0.5]).fuse(hook);
    return { clip };
}`,
    },
    {
        name: 'Shaft with steps, keyway and flat',
        keywords: 'axle stepped shaft shoulder key groove circlip D-shaft motor spindle',
        code: `
import { makeBox, makeCylinder } from 'replicad';

export function design() {
    // Along Z. Each step starts 1 mm inside the previous one.
    const shaft = makeCylinder(6, 20)
        .fuse(makeCylinder(8, 31, [0, 0, 19]))
        .fuse(makeCylinder(5, 21, [0, 0, 49]))
        // Keyway 4 mm wide in the thick section.
        .cut(makeBox([-2, 5.5, 25], [2, 10, 43]))
        // Flat for a set screw.
        .cut(makeBox([-6, 4, 56], [6, 7, 71]))
        .chamfer(0.8, (e) => e.inPlane('XY', 0));
    return { shaft };
}`,
    },
];
