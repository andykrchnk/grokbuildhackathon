import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { SketchPart } from '@repo/types';

import { sketchQueue } from './sketches.ts';

test('batched sketch writes appear separately, use the latest edit and stop at CAD handoff', (context) => {

    context.mock.timers.enable({ apis: ['setTimeout'] });

    const names: string[] = [];

    const queue = sketchQueue((part) => names.push(part.name));

    const base: SketchPart = { id: 'base', name: 'Base', shapes: [{ type: 'box', center: [0, 0, 0], size: [30, 30, 3] }] };

    queue.add(base);
    queue.add({ ...base, id: 'arm', name: 'Arm' });
    queue.add({ ...base, id: 'arm', name: 'Rocker' });
    queue.add({ ...base, id: 'blade', name: 'Blade' });
    assert.deepEqual(names, ['Base']);
    context.mock.timers.tick(350);
    assert.deepEqual(names, ['Base', 'Rocker']);
    queue.clear();
    context.mock.timers.tick(1000);
    assert.deepEqual(names, ['Base', 'Rocker']);
});
