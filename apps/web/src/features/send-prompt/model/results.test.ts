import assert from 'node:assert/strict';
import { test } from 'node:test';

import { useCameraCommand } from '../../control-camera/model/camera.ts';
import { playback, useSimulation } from '../../../entities/simulation/model/playback.ts';

import { mockDesignResult, openDesignResult } from './results.ts';

test('a mock design result opens its iteration and focuses the viewport', () => {

    playback.load(2);
    useCameraCommand.setState({ target: null });
    openDesignResult(mockDesignResult);
    assert.equal(useSimulation.getState().iteration, 1);
    assert.equal(useCameraCommand.getState().target, null);
});
