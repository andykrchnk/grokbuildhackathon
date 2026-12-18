import { memo, type ReactNode } from 'react';

// A drafting-sheet sketch for a project with no model yet: one of four
// mechanical archetypes (spur pair, flange, stepped shaft, bracket) with
// its centre lines and an unlabelled dimension, all seeded from the project
// id so each card keeps its own drawing. It is a placeholder, not the part:
// no numbers, no claims.

const W = 320,
    H = 200;

function seeded(text: string) {

    let h = 2166136261;

    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);

    return () => {

        h = (h + 0x6d2b79f5) | 0;

        let t = Math.imul(h ^ (h >>> 15), 1 | h);

        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

type Rand = ReturnType<typeof seeded>;

const between = (rand: Rand, min: number, max: number) => min + rand() * (max - min);

const int = (rand: Rand, min: number, max: number) => Math.floor(between(rand, min, max + 1));

const f = (n: number) => n.toFixed(1);

function circle(cx: number, cy: number, r: number) {

    return `M${f(cx + r)} ${f(cy)}A${f(r)} ${f(r)} 0 1 0 ${f(cx - r)} ${f(cy)}A${f(r)} ${f(r)} 0 1 0 ${f(cx + r)} ${f(cy)}Z`;
}

function gear(cx: number, cy: number, pitch: number, teeth: number, phase = 0) {

    const step = (Math.PI * 2) / teeth,
        root = pitch * 0.9,
        tip = pitch * 1.08;

    const points: string[] = [];

    for (let tooth = 0; tooth < teeth; tooth++) {

        for (const [offset, r] of [
            [-0.5, root],
            [-0.24, root],
            [-0.14, tip],
            [0.14, tip],
            [0.24, root],
        ] as const) {

            const a = phase + (tooth + offset) * step;

            points.push(`${f(cx + Math.cos(a) * r)} ${f(cy + Math.sin(a) * r)}`);
        }
    }

    return 'M' + points.join('L') + 'Z';
}

function cross(cx: number, cy: number, r: number) {

    return `M${f(cx - r)} ${f(cy)}H${f(cx + r)}M${f(cx)} ${f(cy - r)}V${f(cy + r)}`;
}

/** A horizontal dimension: extension lines, the dimension line, end ticks. */
function dimension(x1: number, x2: number, from: number, at: number) {

    const tick = (x: number) => `M${f(x - 3)} ${f(at + 3)}L${f(x + 3)} ${f(at - 3)}`;

    return `M${f(x1)} ${f(from)}V${f(at + 4)}M${f(x2)} ${f(from)}V${f(at + 4)}M${f(x1)} ${f(at)}H${f(x2)}${tick(x1)}${tick(x2)}`;
}

interface Drawing {
    body: string;
    hidden?: string;
    center: string;
    dims: string;
}

function spurPair(rand: Rand): Drawing {

    const big = int(rand, 24, 30),
        small = int(rand, 11, 15),
        module = between(rand, 3.2, 3.6);

    const r1 = (big * module) / 2,
        r2 = (small * module) / 2;

    const cy = H / 2 + between(rand, -4, 4),
        x1 = W / 2 - r2 * 0.95 + between(rand, -8, 8),
        x2 = x1 + r1 + r2;

    return {
        body: gear(x1, cy, r1, big) + gear(x2, cy, r2, small, Math.PI / small) + circle(x1, cy, r1 * 0.22) + circle(x2, cy, r2 * 0.32),
        hidden: circle(x1, cy, r1 * 0.62),
        center: cross(x1, cy, r1 + 12) + cross(x2, cy, r2 + 12) + circle(x1, cy, r1) + circle(x2, cy, r2),
        dims: dimension(x1, x2, cy + 6, cy + r1 + 18),
    };
}

function flange(rand: Rand): Drawing {

    const cx = W / 2 + between(rand, -10, 10),
        cy = H / 2,
        outer = between(rand, 62, 76),
        bore = outer * between(rand, 0.32, 0.42),
        boltCircle = (outer + bore) / 2 + 4,
        holes = [4, 6, 8][int(rand, 0, 2)]!,
        holeR = between(rand, 4, 6),
        phase = rand() > 0.5 ? Math.PI / holes : 0;

    let body = circle(cx, cy, outer) + circle(cx, cy, bore);

    let center = cross(cx, cy, outer + 12) + circle(cx, cy, boltCircle);

    for (let i = 0; i < holes; i++) {

        const a = phase + (i * Math.PI * 2) / holes,
            hx = cx + Math.cos(a) * boltCircle,
            hy = cy + Math.sin(a) * boltCircle;

        body += circle(hx, hy, holeR);
        center += cross(hx, hy, holeR + 4);
    }

    return { body, hidden: circle(cx, cy, bore + 6), center, dims: dimension(cx - outer, cx + outer, cy + 8, cy + outer + 16) };
}

function shaft(rand: Rand): Drawing {

    const steps = int(rand, 4, 6),
        cy = H / 2,
        total = between(rand, 210, 240),
        left = (W - total) / 2;

    const widths = Array.from({ length: steps }, () => between(rand, 0.6, 1.4));

    const sum = widths.reduce((a, b) => a + b, 0);

    const radii = Array.from({ length: steps }, (_, i) => between(rand, 12, 28) * (i === 0 || i === steps - 1 ? 0.7 : 1));

    let x = left;

    let top = '',
        bottom = '';

    const edges: number[] = [left];

    radii.forEach((r, i) => {

        const w = (widths[i]! / sum) * total;

        top += `${i === 0 ? 'M' : 'L'}${f(x)} ${f(cy - r)}L${f(x + w)} ${f(cy - r)}`;
        bottom = `L${f(x + w)} ${f(cy + r)}L${f(x)} ${f(cy + r)}` + bottom;
        x += w;
        edges.push(x);
    });

    const shoulders = edges
        .slice(1, -1)
        .map((e, i) => `M${f(e)} ${f(cy - Math.min(radii[i]!, radii[i + 1]!))}V${f(cy + Math.min(radii[i]!, radii[i + 1]!))}`)
        .join('');

    const keyAt = int(rand, 1, steps - 2),
        keyX = edges[keyAt]! + 6,
        keyW = edges[keyAt + 1]! - edges[keyAt]! - 12,
        keyH = radii[keyAt]! * 0.35;

    return {
        body: top + bottom + 'Z' + shoulders,
        hidden: keyW > 8 ? `M${f(keyX)} ${f(cy - keyH)}H${f(keyX + keyW)}V${f(cy + keyH)}H${f(keyX)}Z` : undefined,
        center: `M${f(left - 14)} ${f(cy)}H${f(left + total + 14)}`,
        dims: dimension(left, left + total, cy + Math.max(...radii) + 4, cy + Math.max(...radii) + 20),
    };
}

function bracket(rand: Rand): Drawing {

    const w = between(rand, 170, 210),
        h = between(rand, 100, 120),
        leg = between(rand, 0.34, 0.44),
        x = (W - w) / 2,
        y = (H - h) / 2 - 6,
        r = 8;

    const inner = x + w * leg,
        foot = y + h * 0.58;

    const body = `M${f(x + r)} ${f(y)}H${f(inner)}V${f(foot)}H${f(x + w - r)}A${r} ${r} 0 0 1 ${f(x + w)} ${f(foot + r)}V${f(y + h - r)}A${r} ${r} 0 0 1 ${f(x + w - r)} ${f(y + h)}H${f(x + r)}A${r} ${r} 0 0 1 ${f(x)} ${f(y + h - r)}V${f(y + r)}A${r} ${r} 0 0 1 ${f(x + r)} ${f(y)}Z`;

    const holes: [number, number][] = [
        [x + (inner - x) / 2, y + h * 0.24],
        [x + w * 0.62, (foot + y + h) / 2],
        [x + w * 0.86, (foot + y + h) / 2],
    ];

    const holeR = between(rand, 5, 7);

    return {
        body: body + holes.map(([hx, hy]) => circle(hx, hy, holeR)).join(''),
        hidden: `M${f(inner)} ${f(foot)}L${f(inner + 14)} ${f(foot + 14)}`,
        center: holes.map(([hx, hy]) => cross(hx, hy, holeR + 6)).join(''),
        dims: dimension(x, x + w, y + h + 4, y + h + 18),
    };
}

const ARCHETYPES = [spurPair, flange, shaft, bracket];

function Lines({ d, className, dash }: { d?: string; className: string; dash?: string }): ReactNode {

    return d ? <path d={d} className={className} fill="none" strokeDasharray={dash} vectorEffect="non-scaling-stroke" /> : null;
}

/** The seeded sketch, drawn to fill its stage. */
export const Blueprint = memo(function Blueprint({ seed, className }: { seed: string; className?: string }) {

    const rand = seeded(seed);

    // Ids that differ by one character start their streams close together:
    // spin a few draws so the archetype pick decorrelates.
    for (let i = 0; i < 4; i++) rand();

    const drawing = ARCHETYPES[Math.floor(rand() * ARCHETYPES.length)]!(rand);

    return (
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet" aria-hidden className={className} strokeLinecap="round" strokeLinejoin="round">
            <Lines d={drawing.center} className="stroke-(--fluid-accent) opacity-45 [stroke-width:0.75]" dash="10 3 1.5 3" />
            <Lines d={drawing.hidden} className="stroke-muted-foreground opacity-45 [stroke-width:0.75]" dash="4 3" />
            <Lines d={drawing.dims} className="stroke-muted-foreground opacity-55 [stroke-width:0.75]" />
            <Lines d={drawing.body} className="stroke-foreground opacity-60 [stroke-width:1.1]" />
        </svg>
    );
});
