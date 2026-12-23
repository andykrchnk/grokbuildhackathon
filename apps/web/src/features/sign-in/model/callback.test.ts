import assert from 'node:assert/strict';
import { test } from 'node:test';

import { OAuthStartInputZod, SignInErrorZod } from '@repo/types';

import { backTo, DELETING, describeFailure, readReturn } from './callback.ts';

test('a failed sign-in is told once and leaves the address of a shared project as it was', () => {

    assert.deepEqual(readReturn('?design=abc&sign-in=expired&with=google'), {
        returned: { failure: { error: 'expired', provider: 'google' }, deleting: false },
        query: '?design=abc',
    });
    assert.equal(readReturn('?sign-in=expired&with=google').query, '');
});

test('an address without a sign-in stays untouched', () => {

    const query = '?design=a%20b&x=1+2';

    assert.deepEqual(readReturn(query), { returned: { failure: undefined, deleting: false }, query });
});

test('text that somebody put into a link is never shown', () => {

    const text = 'Call 555-0100 to unlock your account';

    const { failure } = readReturn('?' + new URLSearchParams({ 'sign-in': text, with: text })).returned;

    assert.deepEqual(failure, { error: 'unknown', provider: undefined });
    assert.equal(describeFailure(failure!, 'TendonAI'), 'The sign-in did not work. Try again.');
});

test('every reason has a sentence, with and without the name of the service', () => {

    for (const error of [...SignInErrorZod.options, 'unknown' as const])
        for (const provider of ['google', 'github', undefined] as const) assert.match(describeFailure({ error, provider }, 'TendonAI'), /^[A-Z][^{}]+\.$/);

    assert.equal(describeFailure({ error: 'refused', provider: 'github' }, 'TendonAI'), 'GitHub did not confirm the sign-in. Try again.');
    assert.equal(describeFailure({ error: 'unreachable' }, 'TendonAI'), 'Could not reach the service. Try again in a moment.');
    // Not the same as no room: this person can come back.
    assert.equal(describeFailure({ error: 'deleting' }, 'TendonAI'), 'Your old account is still being deleted. Try again later.');
});

test('coming back to delete an account opens that step again, also after the wrong account', () => {

    const at = DELETING.slice(1);

    assert.deepEqual(readReturn(at), { returned: { failure: undefined, deleting: true }, query: '' });
    assert.deepEqual(readReturn(at + '&sign-in=other&with=github').returned, { failure: { error: 'other', provider: 'github' }, deleting: true });
    assert.equal(readReturn('?account=keep').returned.deleting, false);
});

test('only a page of this app with a query is a place to come back to', () => {

    assert.equal(backTo({ pathname: '/', search: '?design=abc' }), '/?design=abc');
    assert.equal(backTo({ pathname: '/', search: '' }), undefined);
    assert.equal(backTo({ pathname: '/privacy', search: '?design=abc' }), undefined);
    assert.equal(backTo({ pathname: '//evil.example/', search: '?design=abc' }), undefined);
    assert.equal(backTo({ pathname: '/', search: '?design=' + 'a'.repeat(300) }), undefined);
});

test('the server takes the longest address that is sent', () => {

    const back = backTo({ pathname: '/', search: '?design=' + 'a'.repeat(300 - '/?design='.length) });

    assert.ok(OAuthStartInputZod.safeParse({ provider: 'google', back }).success);
    assert.ok(back);
});
