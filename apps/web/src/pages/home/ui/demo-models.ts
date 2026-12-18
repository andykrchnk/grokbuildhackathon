import type { DesignPreview } from '@repo/types';

// Development only: small synthetic assemblies, in metres, for the demo's
// thumbnails. Flat-shaded meshes built from boxes, cylinders and extruded
// gear outlines; every triangle has its own vertices so edges stay crisp.

type V = { x: number; y: number; z: number };

type Part = DesignPreview['parts'][number];

class MeshBuilder {
    vertices: V[] = [];

    triangles: [number, number, number][] = [];

    tri(a: V, b: V, c: V) {

        const i = this.vertices.length;

        this.vertices.push(a, b, c);
        this.triangles.push([i, i + 1, i + 2]);
    }

    quad(a: V, b: V, c: V, d: V) {

        this.tri(a, b, c);
        this.tri(a, c, d);
    }

    /** A prism from a star-shaped outline in XY, extruded along Z. */
    extrude(outline: [number, number][], depth: number, offset: V = { x: 0, y: 0, z: 0 }) {

        const front = depth / 2,
            back = -depth / 2;

        const at = ([x, y]: [number, number], z: number): V => ({ x: x + offset.x, y: y + offset.y, z: z + offset.z });

        const centerF = at([0, 0], front),
            centerB = at([0, 0], back);

        outline.forEach((point, i) => {

            const next = outline[(i + 1) % outline.length]!;

            this.tri(centerF, at(point, front), at(next, front));
            this.tri(centerB, at(next, back), at(point, back));
            this.quad(at(point, back), at(next, back), at(next, front), at(point, front));
        });

        return this;
    }

    box(w: number, h: number, d: number, c: V) {

        const x0 = c.x - w / 2,
            x1 = c.x + w / 2,
            y0 = c.y - h / 2,
            y1 = c.y + h / 2,
            z0 = c.z - d / 2,
            z1 = c.z + d / 2;

        const p = (x: number, y: number, z: number) => ({ x, y, z });

        this.quad(p(x0, y0, z1), p(x1, y0, z1), p(x1, y1, z1), p(x0, y1, z1));
        this.quad(p(x1, y0, z0), p(x0, y0, z0), p(x0, y1, z0), p(x1, y1, z0));
        this.quad(p(x0, y1, z1), p(x1, y1, z1), p(x1, y1, z0), p(x0, y1, z0));
        this.quad(p(x0, y0, z0), p(x1, y0, z0), p(x1, y0, z1), p(x0, y0, z1));
        this.quad(p(x1, y0, z1), p(x1, y0, z0), p(x1, y1, z0), p(x1, y1, z1));
        this.quad(p(x0, y0, z0), p(x0, y0, z1), p(x0, y1, z1), p(x0, y1, z0));

        return this;
    }

    mesh() {

        return { vertices: this.vertices, triangles: this.triangles };
    }
}

function circleOutline(r: number, segments = 40): [number, number][] {

    return Array.from({ length: segments }, (_, i) => {

        const a = (i / segments) * Math.PI * 2;

        return [Math.cos(a) * r, Math.sin(a) * r];
    });
}

function gearOutline(teeth: number, pitch: number, phase = 0): [number, number][] {

    const step = (Math.PI * 2) / teeth,
        root = pitch * 0.9,
        tip = pitch * 1.08;

    const out: [number, number][] = [];

    for (let t = 0; t < teeth; t++) {

        for (const [o, r] of [
            [-0.5, root],
            [-0.24, root],
            [-0.14, tip],
            [0.14, tip],
            [0.24, root],
        ] as const) {

            const a = phase + (t + o) * step;

            out.push([Math.cos(a) * r, Math.sin(a) * r]);
        }
    }

    return out;
}

const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };

// Lays an XY-extruded part flat: -90° about X, so its axis points up.
const FLAT = { x: -Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 };

function part(id: string, name: string, mesh: Part['mesh'], position: V, rotation = IDENTITY): Part {

    return {
        id,
        name,
        material: { name: 'Steel', density: 7850, friction: 0.4 },
        transform: { position, rotation },
        mesh,
        motion: 'dynamic',
    };
}

function assembly(name: string, parts: Part[]): DesignPreview {

    return { assembly: { name, groups: [{ name: 'Parts', components: parts.map(({ id, name: partName }) => ({ id, name: partName, material: 'Steel' })) }] }, parts };
}

function spurReducer(): DesignPreview {

    const big = 0.06,
        small = 0.026,
        axisY = 0.085,
        x1 = -0.03,
        x2 = x1 + big + small;

    return assembly('Spur gear reducer', [
        part('base', 'Base plate', new MeshBuilder().box(0.24, 0.012, 0.11, { x: 0.012, y: 0, z: 0 }).mesh(), { x: 0, y: 0.006, z: 0 }),
        part('seat-a', 'Bearing seat A', new MeshBuilder().box(0.03, 0.08, 0.024, { x: x1, y: 0, z: -0.038 }).box(0.03, 0.08, 0.024, { x: x2, y: 0, z: -0.038 }).mesh(), {
            x: 0,
            y: 0.052,
            z: 0,
        }),
        part(
            'shafts',
            'Shafts',
            new MeshBuilder().extrude(circleOutline(0.007), 0.1, { x: x1, y: 0, z: -0.01 }).extrude(circleOutline(0.006), 0.1, { x: x2, y: 0, z: -0.01 }).mesh(),
            { x: 0, y: axisY, z: 0 },
        ),
        part('driven', 'Driven gear', new MeshBuilder().extrude(gearOutline(36, big), 0.016, { x: x1, y: 0, z: 0.02 }).mesh(), { x: 0, y: axisY, z: 0 }),
        part('pinion', 'Pinion', new MeshBuilder().extrude(gearOutline(16, small, Math.PI / 16), 0.02, { x: x2, y: 0, z: 0.02 }).mesh(), { x: 0, y: axisY, z: 0 }),
    ]);
}

function planetary(): DesignPreview {

    const sun = 0.02,
        planet = 0.018,
        orbit = sun + planet;

    const planets = new MeshBuilder();

    for (let i = 0; i < 3; i++) {

        const a = (i / 3) * Math.PI * 2;

        planets.extrude(gearOutline(14, planet, a), 0.014, { x: Math.cos(a) * orbit, y: Math.sin(a) * orbit, z: 0 });
    }

    return assembly('Planetary stage', [
        part('carrier', 'Carrier', new MeshBuilder().extrude(circleOutline(0.066, 64), 0.008).mesh(), { x: 0, y: 0.004, z: 0 }, FLAT),
        part('sun', 'Sun gear', new MeshBuilder().extrude(gearOutline(16, sun, Math.PI / 16), 0.016).mesh(), { x: 0, y: 0.016, z: 0 }, FLAT),
        part('planets', 'Planets', planets.mesh(), { x: 0, y: 0.016, z: 0 }, FLAT),
        part('input', 'Input shaft', new MeshBuilder().extrude(circleOutline(0.006), 0.06).mesh(), { x: 0, y: 0.04, z: 0 }, FLAT),
    ]);
}

function bearingSeat(): DesignPreview {

    return assembly('Bearing seat', [
        part('block', 'Pillow block', new MeshBuilder().box(0.12, 0.016, 0.05, { x: 0, y: 0, z: 0 }).box(0.06, 0.04, 0.05, { x: 0, y: 0.028, z: 0 }).mesh(), {
            x: 0,
            y: 0.008,
            z: 0,
        }),
        part('housing', 'Housing', new MeshBuilder().extrude(circleOutline(0.032, 56), 0.05).mesh(), { x: 0, y: 0.06, z: 0 }),
        part('shaft', 'Shaft', new MeshBuilder().extrude(circleOutline(0.012), 0.16).mesh(), { x: 0, y: 0.06, z: 0 }),
        part('bolts', 'Bolts', new MeshBuilder().box(0.01, 0.02, 0.01, { x: -0.045, y: 0, z: 0 }).box(0.01, 0.02, 0.01, { x: 0.045, y: 0, z: 0 }).mesh(), { x: 0, y: 0.022, z: 0 }),
    ]);
}

function pinionShaft(): DesignPreview {

    const shaft = new MeshBuilder();

    // Stepped along X: each step a short cylinder, laid on its side.
    [
        [0.008, 0.03],
        [0.011, 0.05],
        [0.014, 0.02],
        [0.011, 0.04],
        [0.008, 0.03],
    ].reduce((x, [r, length]) => {

        shaft.extrude(circleOutline(r!), length!, { x: 0, y: 0, z: x + length! / 2 });

        return x + length!;
    }, -0.085);

    const side = { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 };

    return assembly('Pinion shaft', [
        part('shaft', 'Stepped shaft', shaft.mesh(), { x: 0, y: 0.03, z: 0 }, side),
        part('pinion', 'Pinion', new MeshBuilder().extrude(gearOutline(14, 0.026), 0.024).mesh(), { x: 0.012, y: 0.03, z: 0 }, side),
        part('key', 'Key', new MeshBuilder().box(0.03, 0.004, 0.006, { x: 0, y: 0, z: 0 }).mesh(), { x: -0.045, y: 0.043, z: 0 }),
    ]);
}

/** Synthetic models for the demo, by sample name. */
export const DEMO_MODELS: Record<string, () => DesignPreview> = {
    'Spur gear reducer': spurReducer,
    'Pinion shaft, keyed revision': pinionShaft,
    'Bearing seat clearance study': bearingSeat,
    'Planetary stage, 4:1': planetary,
};
