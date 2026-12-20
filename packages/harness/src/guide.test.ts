import { test } from 'node:test';
import assert from 'node:assert/strict';

import { $$cad } from '@repo/cad';

import { $$harness } from './harness.ts';

test('prismatic datum between two rails requires paired housing support and matched bores', { skip: process.env.CAD_INTEGRATION !== '1' }, async () => {

    const pose = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };

    const part = (id: string, motion: string) => ({ id, name: id, geometry: id, motion, transform: pose, material: { name: 'Steel', density: 7800, friction: 0.3 } });

    const source = $$cad.validateSource({
        design: `import {makeBox, makeCylinder} from 'replicad';
        export function design(){
            const plate=makeBox([-24,-6,-10],[-20,6,10]);
            const cylinder=(r,z)=>makeCylinder(r,42,[-21,0,z],[1,0,0]);
            const guide=plate.fuse(cylinder(2.5,-4)).fuse(cylinder(2.5,4));
            const slider=makeBox([-10,-5,-9],[10,5,9]).cut(cylinder(2.7,-4)).cut(cylinder(2.7,4));
            return {guide,slider};
        }`,
        assembly: {
            version: 1,
            name: 'Guide',
            parts: [part('guide', 'fixed'), part('slider', 'dynamic')],
            joints: [{ id: 'slide', type: 'prismatic', partA: 'guide', partB: 'slider', frameA: pose, frameB: pose, axis: { x: 1, y: 0, z: 0 } }],
        },
    });

    const sandbox = $$harness.createSandbox();

    const design = await sandbox.compile(source);

    assert.deepEqual($$cad.inspectDesign(design).warnings, []);

    const checkMissing = (candidate: typeof design) => assert.match($$cad.inspectDesign(candidate).warnings.join(' '), /guide has no material/);

    const missing = await sandbox.compile({ ...source, design: source.design.replace('.fuse(cylinder(2.5,4))', '') });

    checkMissing(missing);

    const loose = await sandbox.compile({ ...source, design: source.design.replace('cylinder(2.7,-4)', 'cylinder(3.3,-4)') });

    checkMissing(loose);

    const floating = structuredClone(design);

    for (const frame of [floating.joints[0].frameA, floating.joints[0].frameB]) frame.position.x = 0.03;
    checkMissing(floating);

    const fixed = structuredClone(design);

    const { id, partA, partB, frameA, frameB } = fixed.joints[0];

    fixed.joints[0] = { id, partA, partB, frameA, frameB, type: 'fixed' };
    checkMissing(fixed);
});
