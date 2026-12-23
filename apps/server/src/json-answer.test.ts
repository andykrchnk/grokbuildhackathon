import { expect, test } from 'bun:test';

import { jsonIn } from './json-answer.ts';

const review = { part: 'base', driver: null, covered: ['test-0', 'test-1'] };

const json = JSON.stringify(review);

test('reads JSON with or without a fence', () => {

    for (const answer of [json, '\n' + json + ' ', '```json\n' + json + '\n```', '```\n' + json + '\n```']) expect(jsonIn(answer)).toEqual(review);
    expect(jsonIn('[1, 2]')).toEqual([1, 2]);
});

test('reads JSON after what a model says first', () => {

    // The answer of Grok Build 2.0.21 to a review.
    expect(jsonIn("I'll inspect the workspace and the frozen plan so the checks can be bound to real part IDs." + json)).toEqual(review);
    expect(jsonIn('The set {a, b} fits.\n\n```json\n' + json + '\n```\nAll checks are covered.')).toEqual(review);
    expect(jsonIn('First idea: {"part":"arm"}. Better: ' + json)).toEqual(review);
});

test('is not misled by braces and quotes in the values', () => {

    const patch = { before: 'if (a) { b("}") }', after: 'say("\\"{")' };

    expect(jsonIn('Here it is: ' + JSON.stringify(patch))).toEqual(patch);
});

test('refuses an answer without JSON or with only a part of it', () => {

    for (const answer of ['', 'No change needed.', 'Take {this}.', 'So: {"parts": [{"id":"a"}, {"id":', '{"before": "{"']) expect(() => jsonIn(answer)).toThrow(SyntaxError);
});
