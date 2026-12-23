import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEMO_LIMITS } from '@repo/types';

import { whyNoNewProject } from './limit.ts';

test('only a member with a project of their own is told why there is no second one', () => {

    assert.equal(whyNoNewProject('member', 0), undefined);
    assert.match(whyNoNewProject('member', DEMO_LIMITS.projects) ?? '', /one project/);
    assert.match(whyNoNewProject('member', 20) ?? '', /one project/);

    // The team, and a server without sign-in.
    assert.equal(whyNoNewProject('admin', 20), undefined);
    assert.equal(whyNoNewProject(undefined, 20), undefined);
});
