import { test } from 'node:test';
import assert from 'node:assert/strict';

import { useAssembly } from './drive.ts';

test('hiding clears selection and selecting reveals a hidden component', () => {

    const { select, toggle } = useAssembly.getState();

    select('wheel');
    toggle('wheel');
    assert.equal(useAssembly.getState().selected, null);
    assert.deepEqual(useAssembly.getState().hidden, ['wheel']);
    select('wheel');
    assert.deepEqual(useAssembly.getState().hidden, []);
    assert.equal(useAssembly.getState().selected, 'wheel');
});

test('live sketches update by id without replacing a saved assembly', async () => {

    const { sketch, display, select, toggle } = useAssembly.getState();

    const { prepareModel } = await import('./geometry.ts');

    display(null);
    sketch({ id: 'base', name: 'Base', shapes: [{ type: 'box', center: [50, 0, 0], size: [100, 10, 10] }] });
    sketch({ id: 'arm', name: 'Arm', shapes: [{ type: 'rod', from: [0, 0, 0], to: [0, 50, 0], radius: 3 }] });
    select('arm');
    toggle('base');
    sketch({
        id: 'arm',
        name: 'Arm',
        shapes: [
            { type: 'rod', from: [0, 0, 0], to: [50, 0, 0], radius: 3 },
            { type: 'box', center: [0, 0, 0], size: [6, 6, 6] },
        ],
    });

    const { model, latest, selected, hidden } = useAssembly.getState();

    assert.ok(model);
    assert.equal(latest, null);
    assert.equal(selected, 'arm');
    assert.deepEqual(hidden, ['base']);
    assert.deepEqual(
        model.parts.map((p) => p.id),
        ['base', 'arm'],
    );

    const { parts } = prepareModel(model);

    assert.ok(Math.abs((parts[1].geometry.boundingBox?.max.x ?? 0) - 0.05) < 1e-6);

    for (const part of parts) part.geometry.dispose();
    display(null);
});
