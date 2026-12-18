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
