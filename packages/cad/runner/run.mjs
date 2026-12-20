// Container entry point only. Never import generated code into the application process.
import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
import { setOC, makeBox, makeSphere, measureVolume } from 'replicad';

const init = createRequire(import.meta.url)('replicad-opencascadejs');
setOC(await (init.default ?? init)());
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
if (!chunks.length) process.exit(0);
const { design, keys, scene } = JSON.parse(Buffer.concat(chunks).toString());
await writeFile('./work/design.ts', design, { flag: 'wx' });
const module = await import('./work/design.ts');
const solids = module.design();
const meshes = keys.map((key) => {
    const { vertices, triangles } = solids[key].mesh({ tolerance: 0.1, angularTolerance: 0.18 });
    return { vertices, triangles };
});
function place(shape, { position, rotation: { x, y, z, w } }) {
    const axisLength = Math.hypot(x, y, z);
    if (axisLength > 1e-12) shape = shape.rotate((360 * Math.atan2(axisLength, w)) / Math.PI, [0, 0, 0], [x, y, z]);
    return shape.translate([position.x * 1000, position.y * 1000, position.z * 1000]);
}

const bodies = scene.parts.map(({ geometry, transform }) => place(solids[geometry].clone(), transform));
for (const { shape, transform } of scene.objects) {
    if (shape.type === 'sphere') bodies.push(place(makeSphere(shape.radius * 1000), transform));
    else {
        const { x, y, z } = shape.size;
        bodies.push(place(makeBox([-500 * x, -500 * y, -500 * z], [500 * x, 500 * y, 500 * z]), transform));
    }
}
const bounds = bodies.map((body) => body.boundingBox);
const overlaps = [];
for (let i = 0; i < scene.parts.length; i++) {
    for (let j = i + 1; j < bodies.length; j++) {
        if (bounds[i].isOut(bounds[j])) continue;
        // A shared face is legal. Only common material above the CAD noise floor counts.
        const volume = Math.abs(measureVolume(bodies[i].clone().intersect(bodies[j].clone())));
        if (!Number.isFinite(volume)) throw new Error('Invalid common volume');
        if (volume > 0.001) overlaps.push({ i, j, volume });
    }
}
process.stdout.write(JSON.stringify({ meshes, overlaps }));
